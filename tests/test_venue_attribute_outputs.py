"""Public configuration and solved projection/export contract for passive attributes."""
from __future__ import annotations

import base64
from copy import deepcopy
from io import BytesIO
from xml.etree import ElementTree as ET

import jsonschema
from fastapi.testclient import TestClient
from pypdf import PdfReader

from seating_optimizer import Plan, Problem, render_table
from seating_optimizer.api.app import app
from seating_optimizer.plan_presentation import add_venue_metadata, add_table_pattern_matches
from test_api_contract import spec, validate


client = TestClient(app)
QUIET = "Quiet & step-free"
WIDE = "Accessible <wide aisle>"
PRIVATE = "Synthetic private guest annotation"


def venue():
    return {
        "zones": [
            {"id": "floor-1", "name": "Garden Hall", "properties": [QUIET]},
            {"id": "floor-2", "name": "Terrace", "properties": ["Sunny"]},
        ],
        "tables": [
            {"id": "A", "name": "Garden table", "zone_id": "floor-1", "capacity": 2,
             "properties": [WIDE]},
            {"id": "B", "zone_id": "floor-2", "capacity": 2, "properties": ["High stool"]},
        ],
        "layout": {"floors": [
            {"zone_id": "floor-1", "properties": [QUIET], "width": 420, "height": 250,
             "tables": [{"table_id": "A", "x": 20, "y": 30, "width": 200, "height": 130,
                         "properties": [WIDE]}]},
            {"zone_id": "floor-2", "properties": ["Sunny"], "width": 420, "height": 250,
             "tables": [{"table_id": "B", "x": 20, "y": 30, "width": 200, "height": 130,
                         "properties": ["High stool"]}]},
        ]},
    }


def property_rule(rule_id, scope, match, property):
    return {
        "id": rule_id, "name": "Venue requirement " + rule_id, "engine": "venue",
        "mechanism": "property_need", "mode": "hard",
        "criterion": {"subject": "family", "field": "any_tag(language)", "value": "Greek"},
        "property_scope": scope, "property_match": match, "property": property,
    }


def test_configuration_save_load_migration_preserves_both_tag_owners_and_inactive_rule_data():
    base = {"version": 1, "name": "Garden event", **venue(), "rules": [
        {"id": "legacy", "shape": "table_property_need", "mode": "hard", "enabled": False,
         "color": "purple", "icon": "check",
         "parameters": {"attribute": "language", "value": "Greek", "property": WIDE}},
    ]}
    original = client.post("/v1/configurations/validate", json=base)
    assert original.status_code == 200, original.text
    validate(original.json(), "VenueConfiguration")
    migrated = client.post("/v2/configurations/migrate", json=original.json())
    assert migrated.status_code == 200, migrated.text
    config = migrated.json()["configuration"]
    config["rules"].append(property_rule("floor", "floor", "present", QUIET))
    config["rules"].append({"id": "new-draft", "engine": "venue", "mechanism": "property_need",
                            "mode": "soft", "enabled": False, "criterion": None,
                            "property_scope": "floor", "property_match": "absent", "property": None})
    validated = client.post("/v2/configurations/validate", json=config)
    assert validated.status_code == 200, validated.text
    result = validated.json()
    validate(result, "GenericVenueConfiguration")
    assert result["zones"] == original.json()["zones"]
    assert result["tables"] == original.json()["tables"]
    assert result["layout"] == original.json()["layout"]
    assert not result["rules"][0]["enabled"] and not result["rules"][-1]["enabled"]
    assert result["rules"][1]["property_scope"] == "floor"
    assert result["rules"][0]["color"] == "purple" and result["rules"][0]["icon"] == "check"
    assert result["rules"][-1]["color"] == "auto" and result["rules"][-1]["icon"] == "auto"
    assert result["rules"][-1]["property_match"] == "absent"
    replay = client.post("/v2/configurations/validate", json=result)
    assert replay.status_code == 200 and replay.json() == result

    # Legacy configuration without either metadata representation still has
    # empty defaults and can be loaded/migrated without scoring changes.
    old = deepcopy(base)
    for zone in old["zones"]:
        zone.pop("properties")
    for table in old["tables"]:
        table.pop("properties")
    for floor in old["layout"]["floors"]:
        floor.pop("properties")
        for drawing in floor["tables"]:
            drawing.pop("properties")
    old_result = client.post("/v1/configurations/validate", json=old)
    assert old_result.status_code == 200, old_result.text
    assert all(not zone["properties"] for zone in old_result.json()["zones"])
    assert all(not floor["properties"] for floor in old_result.json()["layout"]["floors"])


def test_geometry_import_preserves_omitted_existing_floor_attrs_but_honors_explicit_clear():
    inputs = venue()
    initial = deepcopy(inputs["layout"])
    initial["floors"][0].pop("properties")
    initial["floors"][1]["properties"] = []
    import json
    request = {
        "files": [{"filename": "new-map.json",
                   "content_base64": base64.b64encode(json.dumps(initial).encode()).decode()}],
        "zones": inputs["zones"],
    }
    validate(request, "LayoutImportRequest")
    response = client.post("/v1/layouts/import", json=request)
    assert response.status_code == 200, response.text
    validate(response.json(), "VenueLayout")
    assert response.json()["floors"][0]["properties"] == [QUIET]
    assert response.json()["floors"][1]["properties"] == []


def test_actual_plan_metadata_and_normalized_guest_fields_survive_every_public_export():
    inputs = venue()
    problem = {
        "session_id": "venue-attributes-demo", **inputs,
        "guests": [
            {"id": "g1", "name": "Alex Example", "group_id": "family-alpha", "group_name": "Alpha",
             "attributes": {"language": " English, Greek, english ", "age": 31,
                            "confirmed": False, "notes": PRIVATE}},
            {"id": "g2", "name": "Blair Example", "group_name": "Blair",
             "attributes": {"language": "French"}},
        ],
        "rules": [
            property_rule("floor", "floor", "present", QUIET),
            property_rule("avoid", "table", "absent", "High stool"),
            {"id": "lock", "engine": "venue", "mechanism": "locked_assignment", "mode": "hard",
             "target": "g2", "table": "B"},
            {"id": "greek-pattern", "name": "Specific table reward", "engine": "inter",
             "mechanism": "table_pattern", "mode": "soft", "polarity": "reward", "weight": 5,
             "color": "teal", "icon": "star",
             "conditions": [{"fact": "count", "op": "==", "value": 1,
                             "criterion": {"subject": "guest", "field": "language", "value": "Greek"}}]},
            {"id": "single-pattern", "engine": "inter", "mechanism": "table_pattern", "mode": "soft",
             "polarity": "penalty", "weight": 2,
             "conditions": [{"fact": "groups_at_table", "op": "==", "value": 1}]},
        ],
        "config": {"workers": 1, "time_limit_seconds": 2},
    }
    # Old geometry may omit floor metadata; canonical values fill the
    # omitted mirror. Explicit conflicting floor tags fail input validation.
    # The longstanding bare-solve table geometry compatibility stays intact.
    problem["layout"]["floors"][0].pop("properties")
    problem["layout"]["floors"][0]["tables"][0]["properties"] = ["Obsolete table mirror"]
    validate(problem, "GenericProblem")
    solved = client.post("/v2/solve", json=problem)
    assert solved.status_code == 200, solved.text
    plan = solved.json()
    validate(plan, "GenericPlan")
    assert plan["status"] in {"optimal", "feasible"}
    assert sum(t["occupied"] for t in plan["tables"]) == 2
    assert not plan["not_seated"] and not plan["pending_groups"]
    assert plan["zone_names"] == {"floor-1": "Garden Hall", "floor-2": "Terrace"}
    assert plan["zone_properties"] == {"floor-1": [QUIET], "floor-2": ["Sunny"]}
    assert {t["table_id"]: t["properties"] for t in plan["tables"]} == {"A": [WIDE], "B": ["High stool"]}
    assert plan["layout"]["floors"][0]["properties"] == [QUIET]
    assert plan["layout"]["floors"][0]["tables"][0]["properties"] == [WIDE]
    alpha = next(a for a in plan["assignments"] if a["group_id"] == "family-alpha")
    assert alpha["table_id"] == "A"
    assert alpha["guest_attributes"] == [{"language": "English, Greek", "age": 31,
                                          "confirmed": False, "notes": PRIVATE}]
    reasons = {r["rule_id"]: r["description"] for r in alpha["reasons"]}
    assert "Garden Hall" in reasons["floor"] and QUIET in reasons["floor"]
    assert "does not have the excluded attribute" in reasons["avoid"]
    assert "High stool" in reasons["avoid"]
    score = {entry["rule_id"]: entry["points"] for entry in plan["score_breakdown"]}
    assert score["greek-pattern"] == 5 and score["single-pattern"] == -4
    assert {(p["rule_id"], p["table_id"], p["points"]) for p in plan["pattern_matches"]} == {
        ("greek-pattern", "A", 5), ("single-pattern", "A", -2), ("single-pattern", "B", -2),
    }
    assert plan["total_score"] == 1
    assert not any("did not reconcile" in warning for warning in plan["validation_warnings"])

    machine = client.post("/v2/exports/json", json=plan)
    assert machine.status_code == 200 and machine.json() == plan

    text = client.post("/v2/exports/table", json=plan)
    assert text.status_code == 200
    assert "Floor attributes: " + QUIET in text.text
    assert "Table attributes: " + WIDE in text.text
    assert "Garden Hall" in text.text and "Terrace" in text.text and "floor-1" not in text.text
    assert PRIVATE not in text.text

    for route in ("people-list/html?group_by=floor", "table-list/html?group_by=table"):
        print_response = client.post("/v2/exports/" + route, json=plan)
        assert print_response.status_code == 200, print_response.text
        print_doc = ET.fromstring(print_response.text)
        labels = [span.text for span in print_doc.findall('.//span[@class="venue-attributes"]')]
        assert "Floor attributes: " + QUIET in labels and "Table attributes: " + WIDE in labels
        assert PRIVATE not in "".join(print_doc.itertext())
        assert "Obsolete" not in print_response.text
        # The visible text contains & and < as data, never injected markup.
        assert "Garden Hall" in "".join(print_doc.itertext())

    selected = client.post("/v2/exports/people-list/html", params={"fields": "language"}, json=plan)
    assert selected.status_code == 200, selected.text
    assert "English, Greek" in "".join(ET.fromstring(selected.text).itertext())
    assert PRIVATE not in selected.text

    svg = client.post("/v2/exports/floor-map/svg", json=plan)
    assert svg.status_code == 200, svg.text
    root = ET.fromstring(svg.json()["pages"][0]["svg"])
    ns = {"s": "http://www.w3.org/2000/svg"}
    assert root.find("s:desc", ns).text == "Floor attributes: " + QUIET
    assert root.find('.//s:g[@data-table-id="A"]/s:desc', ns).text == "Table attributes: " + WIDE
    assert "Garden Hall" in root.find("s:title", ns).text
    for route in ("floor-map/pdf", "table-cards/pdf"):
        pdf = client.post("/v2/exports/" + route, json=plan)
        assert pdf.status_code == 200, pdf.text
        pages = PdfReader(BytesIO(pdf.content)).pages
        assert len(pages) == 2
        printed = pages[0].extract_text()
        assert "Garden Hall" in printed and QUIET in printed and WIDE in printed
        assert PRIVATE not in printed and "floor-1" not in printed


def test_projection_is_read_only_on_input_and_no_layout_is_required_for_canonical_tags():
    problem = Problem.model_validate({
        "session_id": "metadata-only", **venue(), "guests": [{"id": "g", "name": "Guest"}],
    })
    problem.layout.floors[0].properties = ["Old drawing metadata"]
    before = problem.model_dump()
    plan = Plan.model_validate({
        "session_id": problem.session_id, "status": "feasible", "layout": problem.layout,
        "tables": [{"table_id": "A", "zone_id": "floor-1", "capacity": 2,
                    "occupied": 0, "empty_seats": 2}],
    })
    add_venue_metadata(plan, problem)
    assert problem.model_dump() == before
    assert plan.layout.floors[0].properties == [QUIET]
    assert plan.tables[0].properties == [WIDE]
    # The snapshot lists have their own identities and do not read a later
    # unsolved editing state.
    problem.zones[0].properties.append("New floor draft")
    problem.tables[0].properties.append("New table draft")
    assert plan.zone_properties["floor-1"] == [QUIET]
    assert plan.tables[0].properties == [WIDE]
    plan.layout = None
    assert "Floor attributes: " + QUIET in render_table(plan)

    old = Plan.model_validate({
        "session_id": "old-plan", "status": "feasible",
        "tables": [{"table_id": "OLD", "zone_id": "legacy", "capacity": 4,
                    "occupied": 0, "empty_seats": 4}],
    })
    assert old.zone_properties == {} and old.tables[0].properties == []
    assert "attributes:" not in render_table(old) and "legacy" in render_table(old)


def test_generic_catalog_and_shared_attribute_script_expose_new_data_contract():
    catalog = client.get("/v2/rules/catalog")
    assert catalog.status_code == 200
    doc = spec()
    schema = doc["paths"]["/v2/rules/catalog"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
    jsonschema.validate(catalog.json(), {**schema, "components": doc["components"]},
                        cls=jsonschema.Draft202012Validator)
    need = next(item for item in catalog.json() if item["mechanism"] == "property_need")
    assert need["property_predicate"]["defaults"] == {"property_scope": "table", "property_match": "present"}
    assert set(need["property_predicate"]["scopes"]) == {"table", "floor"}
    assert set(need["property_predicate"]["matches"]) == {"present", "absent"}
    presets = [preset for item in catalog.json() for preset in item.get("presets", [])]
    assert presets and all(p["rule"]["enabled"] is False for p in presets)
    assert all("id" not in p["rule"] for p in presets)
    vocabulary = client.get("/assets/attribute-vocabulary.js")
    assert vocabulary.status_code == 200 and "text/javascript" in vocabulary.headers["content-type"]
    assert "attributeVocabulary" in vocabulary.text
    visuals = client.get("/assets/rule-visuals.js")
    assert visuals.status_code == 200 and "text/javascript" in visuals.headers["content-type"]
    assert "renderScoreBadge" in visuals.text
    for model in ("Rule", "GenericRule"):
        fields = doc["components"]["schemas"][model]["properties"]
        assert fields["color"]["$ref"].endswith("/RuleColor")
        assert fields["icon"]["$ref"].endswith("/RuleIcon")
    assert doc["components"]["schemas"]["RuleColor"]["default"] == "auto"
    assert doc["components"]["schemas"]["RuleIcon"]["default"] == "auto"


def test_table_pattern_projection_omits_unsound_score_attributions_and_reports_parity_problem():
    from seating_optimizer import GenericRule

    problem = Problem.model_validate({"session_id": "pattern-projection", **venue(),
                                      "guests": [{"id": "g", "name": "Example"}]})
    rule = GenericRule.model_validate({"id": "pattern", "name": "One guest table", "engine": "inter",
        "mechanism": "table_pattern", "mode": "soft", "polarity": "reward", "weight": 5,
        "conditions": [{"fact": "occupied_seats", "op": "==", "value": 1}]})
    plan = Plan.model_validate({"session_id": problem.session_id,"status":"feasible",
        "total_score": 6,"score_breakdown":[{"rule_id":"pattern","points":6}],
        "tables":[{"table_id":"A","zone_id":"floor-1","capacity":2,"occupied":1,"empty_seats":1},
                  {"table_id":"B","zone_id":"floor-2","capacity":2,"occupied":0,"empty_seats":2}],
        "assignments":[{"group_id":"guest:g","table_id":"A","guest_ids":["g"],"guest_names":["Example"]}]})
    warning = add_table_pattern_matches(plan, problem, [rule])
    assert warning and "signed sum did not match" in warning[0]
    assert not plan.pattern_matches and plan.total_score == 6 and plan.score_breakdown[0].points == 6
    plan.score_breakdown[0].points = 5
    plan.total_score = 5
    assert add_table_pattern_matches(plan, problem, [rule]) == []
    assert [(p.table_id, p.points) for p in plan.pattern_matches] == [("A", 5)]
