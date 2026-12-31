"""One shared condition vocabulary; no field-specific solver cases or auto rules."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from seating_optimizer import (
    Criterion, FloorLayout, GenericProblem, GenericRule, Guest, Problem, Rule,
    SolverConfig, Table, TableDrawing, VenueLayout, Zone,
    solve, solve_generic, score_fixed_plan, hard_violations,
)
from seating_optimizer.generic_rules import (
    match_guest, match_family, criterion_field_state, mechanism_catalog,
)
from seating_optimizer.rule_migration import migrate_instance, migrate_rules

CONFIG = SolverConfig(time_limit_seconds=3, workers=1, random_seed=42)


def guest(id, group=None, **attrs):
    return Guest(id=id, name=id, group_id=group, attributes=attrs)


def placement(plan):
    return {guest_id: assignment.table_id for assignment in plan.assignments
            for guest_id in assignment.guest_ids}


def need(*, id="custom-need", scope="table", match="present", property="quiet",
         mode="hard", criterion=None, **style):
    return GenericRule(
        id=id, engine="venue", mechanism="property_need", mode=mode,
        polarity="penalty" if mode == "soft" else None,
        weight=4 if mode == "soft" else None,
        criterion=criterion or {"field": "request", "op": "==", "value": "quiet"},
        property=property, property_scope=scope, property_match=match, **style,
    )


def test_literal_member_tokens_and_known_absence():
    g = guest("one", request="Wheelchair,  Quiet, WHEELCHAIR", label="01, north",
              age="68.0")
    assert match_guest(g, Criterion(field="request", value="wheelchair"))
    assert match_guest(g, Criterion(field="request", op="in", value=["QUIET", "other"]))
    assert not match_guest(g, Criterion(field="request", value="chair"))
    assert not match_guest(g, Criterion(field="request", op="!=", value="quiet"))
    assert match_guest(g, Criterion(field="request", op="!=", value="stairs"))
    assert not match_guest(g, Criterion(field="missing", op="!=", value="stairs"))
    c = Criterion(field="label", op="in", value=["01", "south"])
    assert criterion_field_state([g], c).compatible and match_guest(g, c)
    assert not match_guest(g, Criterion(field="label", value="1"))
    assert match_guest(g, Criterion(field="age", value=68))
    assert match_guest(g, Criterion(field="age", op=">=", value=65))
    assert not match_guest(g, Criterion(field="request", op=">=", value=65))


def test_family_any_tag_on_free_form_column_and_numeric_aggregate_unchanged():
    family = [guest("a", "F", **{"Mobility Needs": "Wheelchair, stroller", "age": 72}),
              guest("b", "F", **{"Mobility Needs": "quiet", "age": "5"})]
    c = Criterion(field="any_tag(Mobility Needs)", value="wheelchair")
    assert c.subject == "family" and match_family(family, c)
    assert match_family(family, Criterion(field="any_tag(Mobility Needs)", value=None))
    assert not match_family(family, Criterion(field="any_tag(Mobility Needs)", op="!=", value="quiet"))
    assert match_family(family, Criterion(field="any_tag(Mobility Needs)", op="!=", value="stairs"))
    assert not match_family(family, Criterion(field="any_tag(missing)", op="!=", value="stairs"))
    assert match_family(family, Criterion(field="min(age)", op="<", value=6))
    with pytest.raises(ValidationError):
        Criterion(field="any_tag(Mobility Needs)", op=">", value=3)


def test_literal_named_family_and_name_never_split_numeric_or_commas():
    a = Guest(id="a", name="Cohen, David", group_id="001")
    b = Guest(id="b", name="Cohen", group_id="1")
    c = Guest(id="c", name="Else", group_id="A,B")
    assert match_guest(a, Criterion(field="party", value="001"))
    assert not match_guest(b, Criterion(field="party", value="001"))
    assert match_guest(b, Criterion(field="party", op="!=", value="001"))
    assert match_guest(c, Criterion(field="party", op="in", value=["A,B", "Z"]))
    assert not match_guest(c, Criterion(field="party", value="A"))
    assert match_guest(a, Criterion(field="name", value="Cohen, David"))
    assert not match_guest(a, Criterion(field="name", value="David"))
    with pytest.raises(ValidationError):
        Criterion(field="party", value=1)


def fixture_venue():
    zones = [Zone(id="safe", name="Garden Hall", properties=["Lift"]),
             Zone(id="other", name="Terrace", properties=["Noise"])]
    tables = [Table(id="A", zone_id="safe", capacity=2, properties=["wide"]),
              Table(id="B", zone_id="safe", capacity=2, properties=["speaker"]),
              Table(id="C", zone_id="other", capacity=8)]
    layout = VenueLayout(floors=[
        FloorLayout(zone_id="safe", width=250, height=130, properties=["Lift"], tables=[
            TableDrawing(table_id="A", x=0, y=0, width=100, height=100, properties=["wide"]),
            TableDrawing(table_id="B", x=102, y=0, width=100, height=100, properties=["speaker"])]),
        FloorLayout(zone_id="other", width=150, height=130, properties=["Noise"], tables=[
            TableDrawing(table_id="C", x=0, y=0, width=100, height=100)]),
    ])
    return zones, tables, layout


@pytest.mark.parametrize("engine", ["legacy", "generic"])
@pytest.mark.parametrize(("property_name", "match"), [("lift", "present"), ("noise", "absent")])
def test_floor_property_hard_split_uses_only_admissible_adjacent_tables(engine, property_name, match):
    zones, tables, layout = fixture_venue()
    members = [guest("a", "F", request="quiet, lift"), guest("b", "F"), guest("c", "F")]
    legacy = Rule(id="floor-condition", shape="table_property_need", mode="hard", parameters={
        "attribute": "request", "value": "lift", "property": property_name,
        "property_scope": "floor", "property_match": match,
    })
    problem = Problem(session_id="admissible-floor", zones=zones, tables=tables, layout=layout,
                      guests=members, rules=[legacy], config=CONFIG)
    result = solve(problem, engine=engine)
    assert result.status in ("optimal", "feasible"), result.conflicting_constraints
    assert set(placement(result).values()) == {"A", "B"}
    assert set(placement(result)) == {"a", "b", "c"}
    assert not result.not_seated
    assert result.total_score == 0


@pytest.mark.parametrize("engine", ["legacy", "generic"])
def test_impossible_hard_attribute_does_not_confirm_any_unseating(engine):
    zones, tables, layout = fixture_venue()
    legacy = Rule(id="impossible", shape="table_property_need", mode="hard", parameters={
        "attribute": "request", "value": "quiet", "property": "never-present",
        "property_scope": "floor",
    })
    result = solve(Problem(session_id="impossible", zones=zones, tables=tables, layout=layout,
                           guests=[guest("a", "F", request="quiet"), guest("b", "F")],
                           rules=[legacy], config=CONFIG), engine=engine)
    assert result.status == "infeasible", result.message
    assert any("impossible" in name for name in result.conflicting_constraints)
    assert not result.not_seated and not result.assignments


def test_fixed_hard_evaluator_propagates_one_match_and_requires_floor_metadata():
    zones, tables, _ = fixture_venue()
    members = [guest("a", "F", request="quiet"), guest("b", "F")]
    floor_rule = need(scope="floor", property="Noise", match="absent")
    assert hard_violations(members, tables, {"a":"A", "b":"C"}, [floor_rule], zones=zones) == ["custom-need"]
    assert hard_violations(members, tables, {"a":"A", "b":"B"}, [floor_rule], zones=zones) == []
    with pytest.raises(ValueError, match="actual floor metadata"):
        hard_violations(members, tables, {"a":"A", "b":"B"}, [floor_rule])
    soft = need(scope="floor", property="Noise", match="absent", mode="soft")
    with pytest.raises(ValueError, match="actual floor metadata"):
        score_fixed_plan(members, tables, {"a":"A", "b":"B"}, [soft])


def test_hard_floor_match_and_absent_table_conflict_are_independent():
    zones, tables, layout = fixture_venue()
    # Two distinct custom conditions, not mobility/quiet special rules.
    family = [guest("a", "F", support="folio, interpreter"), guest("b", "F")]
    floor_rule = need(id="floor-required", scope="floor", property="lift",
                      criterion={"field":"any_tag(support)", "value":"interpreter"})
    table_rule = need(id="speaker-conflict", property="speaker", match="absent",
                      criterion={"field":"any_tag(support)", "value":"folio"})
    plan = solve_generic(GenericProblem(session_id="two-custom", zones=zones, tables=tables,
        layout=layout, guests=family, rules=[floor_rule,table_rule], config=CONFIG))
    assert plan.status in ("optimal", "feasible")
    assert placement(plan) == {"a":"A", "b":"A"}
    assert not plan.not_seated
    assert plan.total_score == 0
    applied = {reason.rule_id for entry in plan.assignments for reason in entry.reasons}
    assert {"floor-required", "speaker-conflict"} <= applied


def test_soft_scope_match_units_and_fixed_plan_are_identical_to_cp_sat():
    zones, tables, layout = fixture_venue()
    family = [guest("a", "F", request="quiet, lift"), guest("b", "F")]
    wanted = GenericRule(id="reward", engine="venue", mechanism="property_fit",
                         mode="soft", polarity="reward", weight=5, property_scope="floor",
                         property_match="present", property="lift",
                         criterion={"field":"any_tag(request)", "value":"lift"})
    conflict = need(id="penalty", scope="table", property="speaker", match="absent", mode="soft")
    fixed = {"a":"B", "b":"B"}
    expected = (1, {"reward":5,"penalty":-4})
    assert score_fixed_plan(family, tables, fixed, [wanted,conflict], zones=zones) == expected
    plan = solve_generic(GenericProblem(session_id="soft-scope", zones=zones, tables=tables,
        layout=layout, guests=family, rules=[wanted,conflict], config=CONFIG, locked_guest_tables=fixed))
    assert plan.status in ("optimal", "feasible")
    assert plan.total_score == expected[0]
    assert {row.rule_id:row.points for row in plan.score_breakdown} == expected[1]
    assert not plan.not_seated


def test_legacy_property_migration_preserves_scope_match_and_documented_score_offset():
    zones, tables, layout = fixture_venue()
    family = [guest("a", "F", request="quiet, lift"), guest("b", "F")]
    legacy = Rule(id="v1", shape="table_property_need", mode="soft", weight=4, parameters={
        "attribute":"request","value":"quiet","property":"speaker",
        "property_scope":"table","property_match":"absent",
    })
    migrated = migrate_instance(legacy)
    assert (migrated.property_scope, migrated.property_match) == ("table", "absent")
    for destination in ("A","B"):
        fixed = {g.id:destination for g in family}
        problem = Problem(session_id="v1-offset", zones=zones, tables=tables, layout=layout,
                          guests=family, rules=[legacy], locked_guest_tables=fixed, config=CONFIG)
        v1 = solve(problem, engine="legacy")
        v2 = solve(problem, engine="generic")
        # Existing v1 satisfied-reward vs v2 missed-penalty difference.
        assert v1.total_score - v2.total_score == 4


@pytest.mark.parametrize(("value","effect","expected"), [(None,"reward",15), ("Hebrew","reward",15),
                                                        ("Hebrew","penalty",-15)])
def test_multitag_pair_scores_once_in_both_engines(value, effect, expected):
    guests = [guest("a", language="Hebrew, Greek"), guest("b", language="hebrew"),
              guest("c", language="Greek, Hebrew"), guest("d", language="English")]
    zones = [Zone(id="z",name="Room")]
    tables = [Table(id="T",zone_id="z",capacity=4)]
    p = {"attribute":"language","effect":effect}
    if value is not None:
        p["value"] = value
    legacy = Rule(id="pair",shape="attribute_grouping",mode="soft",weight=5,parameters=p)
    generic = migrate_instance(legacy)
    mapping = {g.id:"T" for g in guests}
    assert score_fixed_plan(guests,tables,mapping,[generic])[0] == expected
    for engine in ("legacy","generic"):
        plan = solve(Problem(session_id="multitag-pair", zones=zones, tables=tables, guests=guests,
                             rules=[legacy], config=CONFIG),engine=engine)
        assert plan.status in ("optimal","feasible")
        assert plan.total_score == expected


def test_positive_specific_pair_filter_does_not_group_on_unrelated_shared_tag():
    guests = [guest("a", language="Hebrew, Greek"), guest("b", language="English, Greek")]
    tables = [Table(id="T",zone_id="z",capacity=2)]
    rule = GenericRule(id="specific",engine="inter",mechanism="criterion_pairs",mode="soft",
                       polarity="reward",weight=3,
                       criterion={"field":"language","op":"in","value":["Hebrew","English"]})
    assert score_fixed_plan(guests,tables,{"a":"T","b":"T"},[rule])[0] == 0


def test_data_catalogue_is_reusable_inactive_templates_and_keeps_v1_catalogue_shape():
    from seating_optimizer.rule_catalog import rule_catalog
    catalog = mechanism_catalog()
    presets = [entry for spec in catalog for entry in spec["presets"]]
    assert len(presets) >= 17 and len({entry["id"] for entry in presets}) == len(presets)
    for entry in presets:
        template = entry["rule"]
        assert "id" not in template and template["enabled"] is False
        assert template.get("target") in (None,"") and not template.get("zones")
        instance = GenericRule(id="new", **template)
        assert not instance.enabled
        assert instance.color == "auto" and instance.icon == "auto"
        assert instance.description == entry["description"]
    property_item = next(row for row in catalog if row["mechanism"] == "property_need")
    assert property_item["property_predicate"]["defaults"] == {
        "property_scope":"table", "property_match":"present",
    }
    assert set(property_item["property_predicate"]["scopes"]) == {"table","floor"}
    assert set(property_item["property_predicate"]["matches"]) == {"present","absent"}
    v1 = next(shape for shape in rule_catalog().shapes if shape.shape == "table_property_need")
    assert {field.name for field in v1.fields} == {"attribute","value","property"}
    zones, tables, layout = fixture_venue()
    scene = GenericProblem(session_id="no-auto-presets", zones=zones, tables=tables, layout=layout,
                           guests=[guest("a", request="quiet")], config=CONFIG)
    assert scene.rules == []
    result = solve_generic(scene)
    assert result.total_score == 0 and not result.score_breakdown


def historical_rows():
    """Checked-in phase-1 ledger fixture shapes, not the unavailable historic corpus.

    Actual event-specific stable IDs are replaced by synthetic placeholders;
    this proves shape/preset expressivity, not historical placement verdicts.
    """
    def row(id, shape, mode, weight, parameters, enabled=True):
        return {"id":id, "shape":shape, "mode":mode, "weight":weight,
                "parameters":parameters,"enabled":enabled}
    return [
        (row("apart-cohen-levi","pair","hard",None,{"left":"F1","right":"F2","relation":"apart"}),"named-parties-apart"),
        (row("together-anna-maria","pair","hard",None,{"left":"F3","right":"F4","relation":"together"}),"named-parties-together"),
        (row("wheelchair-accessible","table_property_need","hard",None,{"attribute":"mobility","value":"wheelchair","property":"accessible"}),"required-table-match"),
        (row("clan-upper-floor","zone_restriction","hard",None,{"attribute":"Floor Preference","value":"Upper","zone":"FLOOR2"}),"allowed-floors-by-criterion"),
        (row("seniors-ground-floor","zone_restriction","hard",None,{"attribute":"age_layer","value":"Senior","zone":"FLOOR1"}),"allowed-floors-by-criterion"),
        (row("hebrew-grouping","attribute_grouping","soft",2,{"attribute":"language","value":"Hebrew","effect":"reward"}),"group-matching-guests"),
        (row("split-penalty","split_penalty","soft",1000000,{},False),"fewest-family-portions"),
        (row("fill-holes","fill_efficiency","soft",1,{},False),"avoid-empty-seats"),
        (row("hebrew-mixing-penalty","attribute_grouping","soft",2,{"attribute":"language","value":"Hebrew","effect":"penalty"},False),"avoid-conflicting-guests"),
        (row("zone-companionship","zone_companionship","soft",2,{"exclude_groups":[]},False),"avoid-alone-on-floor"),
        (row("clan-tiered-upper-first","tiered_placement","staged",None,{"target":"F1","tiers":[{"zones":["FLOOR2"]},{"zones":["FLOOR1"]}]},False),"rank-party-places"),
        (row("levi-not-ground-first","tiered_placement","staged",None,{"target":"F2","tiers":[{"zones":["FLOOR2"]},{"zones":["FLOOR1"]}]},False),"rank-party-places"),
        (row("low-priority-small-families","low_priority","mark",None,{"selector":"size_below","threshold":4,"grade":2},False),"mark-smaller-families"),
        (row("low-priority-single-guest","low_priority","mark",None,{"selector":"group","group_id":"F5","grade":1},False),"mark-selected-party"),
        (row("capacity-ceiling-record","capacity","hard",None,{},False),None),
        (row("small-group-priority","small_group_priority","soft",1,{},False),"reward-small-party-fit"),
        (row("lonely-last-seat-pattern","global_pattern","soft",2,{"enabled":True,"effect":"penalty","conditions":[{"fact":"groups_at_table","op":"==","value":1},{"fact":"empty_seats","op":"==","value":1}]},False),"last-empty-chair-pattern"),
        (row("pin-wheelchair-g3","pin","hard",None,{"target":"F6","table":"T3"},False),"lock-party-table"),
    ]


def test_all_18_historical_shape_conditions_have_reusable_templates_or_structural_retirement():
    catalog = {entry["id"]:entry["rule"] for spec in mechanism_catalog() for entry in spec["presets"]}
    historic = historical_rows()
    assert len(historic) == 18
    converted, report = migrate_rules([row for row,_ in historic])
    assert len(converted) == 17 and report["retired_instances"] == 1
    assert report["retired"][0]["id"] == "capacity-ceiling-record"
    assert not any(rule["mechanism"] == "capacity" for rule in catalog.values())
    by_id = {rule.id:rule for rule in converted}
    for legacy, preset_id in historic:
        if preset_id is None:
            continue
        migrated = by_id[legacy["id"]]
        template = catalog[preset_id]
        assert (template["engine"],template["mechanism"],template["mode"],template["polarity"]) == (
            migrated.engine,migrated.mechanism,migrated.mode,migrated.polarity,
        )
        # Fill the generic data slots with the reconstructed condition, just as
        # an operator chooses attribute, values, place, weight and selectors.
        params = migrated.model_dump(mode="json", exclude={"id","name","description","color","icon",
                                                           "enabled","legacy_source"})
        activated = GenericRule(id="explicit-operator-selection", **{**template, **params, "enabled":True})
        assert activated.model_dump(mode="json", exclude={"id","name","description","color","icon",
                                                           "enabled","legacy_source"}) == params


def test_visual_metadata_defaults_round_trip_no_score_or_condition_changes():
    default = need(mode="soft")
    assert (default.color,default.icon) == ("auto","auto")
    styled = need(mode="soft", color="rose", icon="check", description="Operator note")
    assert GenericRule.model_validate_json(styled.model_dump_json()) == styled
    guests = [guest("a", request="quiet")]
    tables = [Table(id="T",zone_id="z",capacity=1)]
    mapping = {"a":"T"}
    assert score_fixed_plan(guests,tables,mapping,[styled]) == score_fixed_plan(guests,tables,mapping,[default])
    for key,bad in (("color","url(https://example.invalid)"),("icon","<script>")):
        data = styled.model_dump()
        data[key] = bad
        with pytest.raises(ValidationError):
            GenericRule.model_validate(data)
    legacy = Rule(id="style",shape="table_property_need",mode="hard",
                  parameters={"attribute":"request","property":"quiet"},
                  color="teal",icon="floor",description="Reviewed rule")
    migrated = migrate_instance(legacy)
    assert (migrated.color,migrated.icon,migrated.description) == ("teal","floor","Reviewed rule")
    assert (migrated.legacy_source["color"],migrated.legacy_source["icon"]) == ("teal","floor")


def test_literal_case_normalized_single_tags_are_consistent_in_both_engines():
    guests = [guest("a", language="Hebrew"), guest("b", language="hebrew")]
    zones, tables = [Zone(id="z",name="Room")], [Table(id="T",zone_id="z",capacity=2)]
    rule = Rule(id="pair",shape="attribute_grouping",mode="soft",weight=5,
                parameters={"attribute":"language","value":"Hebrew","effect":"reward"})
    problem = Problem(session_id="casefold-pair", zones=zones, tables=tables, guests=guests,
                      rules=[rule],config=CONFIG)
    assert solve(problem,engine="legacy").total_score == solve(problem,engine="generic").total_score == 5


def test_family_aggregate_argument_is_literal_imported_column_not_nested_expression():
    family = [guest("a", "F", **{"Needs (special)": "quiet, lift"})]
    assert match_family(family, Criterion(field="any_tag(Needs (special))", value="lift"))
    # The string is a literal key selector. It does NOT recursively evaluate min/any.
    assert not match_family(family, Criterion(field="any_tag(any_tag(Needs (special)))", value="lift"))
