"""Contract: manually authored rules preserve polarity, scope and exact points."""
import pytest
from pydantic import ValidationError

from seating_optimizer import (
    GenericProblem, GenericRule, Guest, SolverConfig, Table, Zone, solve_generic,
)
from seating_optimizer.generic_evaluator import hard_violations, score_fixed_plan
from seating_optimizer.generic_rules import mechanism_catalog
from seating_optimizer.rule_migration import migrate_instance, reconstruct_v1_rules, migrate_rules


def event(guests, rule, *, tables=None, locks=None):
    return GenericProblem(
        session_id="manual-terms", zones=[Zone(id="z", name="Hall")],
        tables=tables or [Table(id="T", zone_id="z", capacity=len(guests))],
        guests=guests, rules=[rule], locked_guest_tables=locks or {},
        config=SolverConfig(time_limit_seconds=4, workers=1, random_seed=42),
    )


def guests_fixture():
    return [
        Guest(id="a", name="A", group_id="family", attributes={"language": "Greek"}),
        Guest(id="b", name="B", group_id="family", attributes={"language": "English"}),
        Guest(id="c", name="C", group_id="other", attributes={"language": "French"}),
        Guest(id="d", name="D", group_id="third", attributes={"language": "Greek"}),
        Guest(id="e", name="E", group_id="fourth"),  # Unknown language, never a pair.
    ]


@pytest.mark.parametrize("scope,expected", [(None, -15), ("within", -3), ("across", -12)])
@pytest.mark.parametrize("op,value", [("in", ["Greek", "English"]), ("!=", "French")])
def test_multivalue_cross_pair_penalty_counts_selected_selected_and_selected_other(scope, expected, op, value):
    guests = guests_fixture()
    rule = GenericRule(id="manual-criterion", engine="inter", mechanism="criterion_pairs",
                       mode="soft", polarity="penalty", weight=3,
                       criterion={"field": "language", "op": op, "value": value, "scope": scope})
    problem = event(guests, rule)
    # Five unlike pairs total; the missing-language guest does not contribute.
    where = {g.id: "T" for g in guests}
    assert score_fixed_plan(guests, problem.tables, where, [rule])[0] == expected
    plan = solve_generic(problem)
    assert plan.status == "optimal"
    assert plan.total_score == expected
    assert plan.not_seated == []


@pytest.mark.parametrize("polarity,expected", [("reward", 0), ("penalty", -5)])
def test_pair_relation_scores_unmet_together_on_separate_locked_tables(polarity, expected):
    guests = [Guest(id="a", name="A"), Guest(id="b", name="B")]
    rule = GenericRule(id="new", engine="inter", mechanism="pair_relation",
                       mode="soft", polarity=polarity, weight=5,
                       targets=["a", "b"], relation="together")
    problem = event(guests, rule, tables=[Table(id=t, zone_id="z", capacity=1) for t in ("T", "U")],
                    locks={"a": "T", "b": "U"})
    plan = solve_generic(problem)
    assert plan.status == "optimal"
    assert plan.total_score == expected
    assert score_fixed_plan(guests, problem.tables, problem.locked_guest_tables, [rule])[0] == expected


def test_hard_multivalue_cross_pair_constraint_checks_selected_selected():
    guests = guests_fixture()[:2]
    rule = GenericRule(id="bad-mix", engine="inter", mechanism="criterion_pairs",
                       mode="hard", polarity="penalty",
                       criterion={"field": "language", "op": "in", "value": ["Greek", "English"]})
    problem = event(guests, rule)
    assert solve_generic(problem).status == "infeasible"
    assert hard_violations(guests, problem.tables, {g.id: "T" for g in guests}, [rule]) == ["bad-mix"]


def test_legacy_split_mixing_record_roundtrips_with_no_new_instance():
    original = {"id": "manual-mix", "shape": "split_mixing_penalty", "mode": "soft",
                "weight": 37, "enabled": False, "parameters": {}}
    converted, ledger = migrate_rules([original])
    assert len(converted) == 1
    rule = converted[0]
    assert rule.mechanism == "split_mixing_term"
    assert rule.polarity == "penalty" and rule.weight == 37 and not rule.enabled
    assert reconstruct_v1_rules(converted, ledger) == [original]
    assert migrate_instance({**original, "enabled": True}).enabled


def test_catalog_is_authoritative_for_supported_polarities():
    specs = {(r["engine"], r["mechanism"]): r for r in mechanism_catalog()}
    assert specs["intra", "split_term"]["polarities"] == ["penalty"]
    assert specs["inter", "pair_relation"]["polarities"] == ["reward", "penalty"]
    assert specs["inter", "table_pattern"]["polarities"] == ["reward", "penalty"]
    assert specs["stage", "priority_mark"]["polarities"] == []
    with pytest.raises(ValidationError):
        GenericRule(id="illegal", engine="intra", mechanism="split_term",
                    mode="soft", weight=1, polarity="reward")


def test_guest_selector_can_match_a_family_property_fit_and_a_priority_mark():
    guests = guests_fixture()[:2]
    fit = GenericRule(id="fit", engine="venue", mechanism="property_fit",
                      mode="soft", weight=2, polarity="reward", property="easy-access",
                      criterion={"field": "language", "subject": "guest", "value": "Greek"})
    mark = GenericRule(id="mark", engine="stage", mechanism="priority_mark",
                       mode="mark", selector="criterion", grade=2,
                       criterion={"field": "language", "subject": "guest", "value": "Greek"})
    problem = event(guests, fit,
                    tables=[Table(id="T", zone_id="z", capacity=2, properties=["easy-access"])])
    problem.rules.append(mark)
    result = solve_generic(problem)
    assert result.status == "optimal"
    assert result.total_score == 2  # Per family fit, not per guest.
    assert [m.group_id for m in result.priority_marks] == ["family"]
    assert result.not_seated == [] and result.pending_groups == []


@pytest.mark.parametrize("subject", ["pair", "table"])
def test_unsupported_criterion_subject_rejected_at_schema_boundary(subject):
    with pytest.raises(ValidationError, match="guest or family criterion"):
        GenericRule(id="fit", engine="venue", mechanism="property_fit",
                    mode="soft", weight=2, polarity="reward", property="easy-access",
                    criterion={"field": "language", "subject": subject})
