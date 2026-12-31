"""One real solve proves labels and explanations survive transport and exports."""
from io import BytesIO
from xml.etree import ElementTree as ET

from fastapi.testclient import TestClient
from pypdf import PdfReader

from seating_optimizer.api.app import app


def test_named_floors_and_actual_hard_conditions_survive_solve_and_exports():
    client = TestClient(app)
    problem = {
        "session_id": "named-floor-review",
        "zones": [
            {"id": "floor-1", "name": "Cedar & Coral Room"},
            {"id": "floor-2", "name": "Garden Room"},
        ],
        "tables": [
            {"id": "A", "name": "Cedar Table", "zone_id": "floor-1", "capacity": 2,
             "properties": ["Accessible"]},
            {"id": "B", "zone_id": "floor-2", "capacity": 2},
        ],
        "layout": {"floors": [
            {"zone_id": floor, "width": 420, "height": 250, "tables": [
                {"table_id": table, "x": 60, "y": 45, "width": 180, "height": 115},
            ]}
            for floor, table in [("floor-1", "A"), ("floor-2", "B")]
        ]},
        "guests": [
            {"id": "alex", "name": "Alex Coral", "group_id": "corals",
             "group_name": "Coral Family", "attributes": {"mobility": "wheelchair", "clan": "Coral"}},
            {"id": "beck", "name": "Beck Coral", "group_id": "corals",
             "group_name": "Coral Family", "attributes": {"clan": "Coral"}},
            {"id": "dan", "name": "Dan Vale", "group_name": "Dan Vale",
             "attributes": {"clan": "Vale"}},
            {"id": "eli", "name": "Eli Vale", "group_name": "Eli Vale",
             "attributes": {"clan": "Vale"}},
        ],
        "rules": [
            {"id": "lock", "name": "Reserved family table", "engine": "venue",
             "mechanism": "locked_assignment", "mode": "hard", "target": "alex", "table": "A"},
            {"id": "access", "name": "Accessible seating", "engine": "venue",
             "mechanism": "property_need", "mode": "hard", "property": "accessible",
             "criterion": {"field": "mobility", "value": "wheelchair"}},
            {"id": "floor", "name": "Coral family floor", "engine": "venue",
             "mechanism": "placement_by_criterion", "mode": "hard", "zones": ["floor-1"],
             "criterion": {"field": "clan", "value": "Coral"}},
            {"id": "clan", "name": "Keep matching clan together", "engine": "inter",
             "mechanism": "criterion_pairs", "mode": "hard", "polarity": "reward",
             "criterion": {"field": "clan", "value": "Coral"}},
            {"id": "inactive", "name": "Inactive draft", "engine": "venue",
             "mechanism": "locked_assignment", "mode": "hard", "target": "alex", "table": "B",
             "enabled": False},
            {"id": "unmatched", "name": "Unmatched accessibility requirement", "engine": "venue",
             "mechanism": "property_need", "mode": "hard", "property": "accessible",
             "criterion": {"field": "mobility", "value": "crutches"}},
            {"id": "soft", "name": "Optional floor preference", "engine": "venue",
             "mechanism": "placement_by_criterion", "mode": "soft", "zones": ["floor-1"],
             "weight": 1, "polarity": "reward", "criterion": {"field": "clan", "value": "Coral"}},
        ],
        "config": {"workers": 1, "time_limit_seconds": 2},
    }
    response = client.post("/v2/solve", json=problem)
    assert response.status_code == 200, response.text
    plan = response.json()
    assert plan["status"] in {"optimal", "feasible"}
    assert plan["zone_names"] == {"floor-1": "Cedar & Coral Room", "floor-2": "Garden Room"}
    assert {t["zone_id"] for t in plan["tables"]} == {"floor-1", "floor-2"}
    coral = next(a for a in plan["assignments"] if a["group_id"] == "corals")
    assert coral["table_id"] == "A"
    reasons = {r["rule_id"]: r["description"] for r in coral["reasons"]}
    assert {"lock", "access", "floor", "clan"} <= reasons.keys()
    assert not {"inactive", "unmatched", "soft"} & reasons.keys()
    assert "Cedar Table" in reasons["lock"]
    assert "Mobility includes wheelchair" in reasons["access"] and "accessible" in reasons["access"].lower()
    assert "Clan includes Coral" in reasons["floor"] and "Cedar & Coral Room" in reasons["floor"]
    for entry in plan["assignments"]:
        if entry["group_id"] != "corals":
            assert all(reason["rule_id"].startswith("capacity:") for reason in entry["reasons"])

    exported = client.post("/v2/exports/json", json=plan)
    assert exported.status_code == 200 and exported.json() == plan
    text = client.post("/v2/exports/table", json=plan).text
    assert "Cedar & Coral Room" in text and "Garden Room" in text and "floor-1" not in text

    people = client.post("/v2/exports/people-list/html?group_by=floor", json=plan)
    assert people.status_code == 200, people.text
    people_doc = ET.fromstring(people.text)
    cedar = people_doc.find('.//section[@data-zone-id="floor-1"]')
    assert cedar.find("h2").text == "Floor / room: Cedar & Coral Room"

    tables = client.post("/v2/exports/table-list/html?group_by=table&include_reasons=true", json=plan)
    assert tables.status_code == 200, tables.text
    table_doc = ET.fromstring(tables.text)
    assert table_doc.find(".//title").text == table_doc.find(".//h1").text == "Per-table pages"
    pages = table_doc.findall(".//section")
    assert [page.get("data-table-id") for page in pages] == ["A", "B"]
    assert all("split" in page.get("class").split() for page in pages)
    assert [p.text for p in pages[0].findall('.//span[@class="person"]')] == ["Alex Coral", "Beck Coral"]
    assert set(p.text for p in pages[1].findall('.//span[@class="person"]')) == {"Dan Vale", "Eli Vale"}
    assert "Cedar & Coral Room" in "".join(pages[0].itertext())
    assert pages[0].find('.//p[@data-rule-id="access"]') is not None

    vector = client.post("/v2/exports/floor-map/svg", json=plan)
    assert vector.status_code == 200, vector.text
    svg = ET.fromstring(vector.json()["pages"][0]["svg"])
    assert "Cedar & Coral Room" in svg.find("{http://www.w3.org/2000/svg}title").text
    for route in ("floor-map/pdf", "table-cards/pdf"):
        pdf = client.post(f"/v2/exports/{route}", json=plan)
        assert pdf.status_code == 200, pdf.text
        printed = PdfReader(BytesIO(pdf.content)).pages[0].extract_text()
        assert "Cedar & Coral Room" in printed and "floor-1" not in printed


def test_per_table_print_counts_registration_only_guests_without_inventing_names():
    client = TestClient(app)
    plan = {
        "session_id": "old-registration-count",
        "status": "feasible",
        "tables": [{"table_id": "A", "zone_id": "older-id", "capacity": 4,
                    "occupied": 2, "empty_seats": 2}],
        "assignments": [{"group_id": "registration:party", "group_name": "Party Green",
                         "table_id": "A", "guest_ids": ["one", "two"],
                         "guest_names": ["Party Green (1/2)", "Party Green (2/2)"]}],
    }
    response = client.post("/v2/exports/table-list/html?group_by=table", json=plan)
    assert response.status_code == 200, response.text
    row = ET.fromstring(response.text).find('.//tr[@data-group-id]')
    assert row[1].text == "older-id"  # Old plans remain printable.
    assert row[3].text == "2 registered guests"
    assert not row.findall('.//span[@data-guest-id]')
