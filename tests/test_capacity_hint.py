"""Capacity hints guide search; only CP-SAT proves seating and rule points."""
from collections import Counter, defaultdict

import pytest

from seating_optimizer import GenericProblem, GenericRule, Problem, Rule, solve, solve_generic
from seating_optimizer.capacity_hint import suggest_capacity_hint
from test_split_upper_floor_integration import (
    split_quality_rules, synthetic_230_fixture, upper_floor_fixture,
)


def normalized(inputs):
    groups = defaultdict(list)
    for guest in inputs["guests"]:
        groups[guest.group_id].append(guest)
    adm = {gid: {idx for idx, t in enumerate(inputs["tables"])
                 if t.zone_id == "upper" or gid != "clan"}
           for gid in groups}
    return groups, adm


def execute(engine, inputs, rules):
    if engine == "v1":
        return solve(Problem(**inputs, rules=rules))
    return solve_generic(GenericProblem(**inputs, rules=rules))


def test_capacity_hint_is_complete_deterministic_and_admissible():
    inputs = synthetic_230_fixture()
    groups, adm = normalized(inputs)
    problem = Problem(**inputs, rules=split_quality_rules("v1", upper_only=True))
    hint = suggest_capacity_hint(groups, problem.tables, {"clan"}, adm, problem)
    assert hint is not None
    repeat = suggest_capacity_hint(groups, problem.tables, {"clan"}, adm, problem)
    assert repeat == hint
    assert set(hint) == {g.id for g in problem.guests}
    counts = Counter(hint.values())
    assert all(counts[j] == table.capacity for j, table in enumerate(problem.tables))
    for gid, guests in groups.items():
        assert all(hint[g.id] in adm[gid] for g in guests)
        if gid != "clan":
            assert len({hint[g.id] for g in guests}) == 1


@pytest.mark.parametrize("engine", ["v1", "v2"])
def test_unlocked_230_guests_prove_clean_plan_at_default_config(engine):
    inputs = synthetic_230_fixture()
    plan = execute(engine, inputs, split_quality_rules(engine, upper_only=True))
    assert plan.status == "optimal", plan.message
    assert not plan.not_seated and not plan.pending_groups
    assert sum(len(a.guest_ids) for a in plan.assignments) == 230
    assert {g for a in plan.assignments for g in a.guest_ids} == {g.id for g in inputs["guests"]}
    clan = [a for a in plan.assignments if a.group_id == "clan"]
    assert {a.table_id for a in clan} == {"U5", "U6", "U7"}
    assert sorted(len(a.guest_ids) for a in clan) == [12, 12, 12]
    assert all(t.occupied == t.capacity for t in plan.tables)
    assert plan.total_score == -2
    assert sum(s.points for s in plan.score_breakdown) == -2


@pytest.mark.parametrize("engine", ["v1", "v2"])
def test_locked_guest_skips_hint_and_solver_respects_pin(engine):
    inputs = upper_floor_fixture()
    inputs["locked_guest_tables"] = {"clan-0": "U5"}
    groups, adm = normalized(inputs)
    problem = Problem(**inputs, rules=split_quality_rules("v1"))
    assert suggest_capacity_hint(groups, problem.tables, {"clan"}, adm, problem) is None
    plan = execute(engine, inputs, split_quality_rules(engine))
    assert plan.status == "optimal", plan.message
    assert next(a.table_id for a in plan.assignments if "clan-0" in a.guest_ids) == "U5"
    assert not plan.not_seated and sum(len(a.guest_ids) for a in plan.assignments) == 92


@pytest.mark.parametrize("engine", ["v1", "v2"])
def test_contradictory_locked_hard_venue_remains_infeasible(engine):
    inputs = synthetic_230_fixture()
    # Hard rule places the entire clan upstairs. This individual pin conflicts;
    # neither hint nor solver may override it or decide whom to leave unseated.
    inputs["locked_guest_tables"] = {"clan-0": "G0"}
    plan = execute(engine, inputs, split_quality_rules(engine, upper_only=True))
    assert plan.status == "infeasible", plan.message
    assert not plan.not_seated and not plan.assignments and not plan.pending_groups


@pytest.mark.parametrize("engine", ["v1", "v2"])
def test_unsupported_hard_pair_rule_disables_capacity_hint(monkeypatch, engine):
    import seating_optimizer.solver as legacy_module
    import seating_optimizer.generic_cp as generic_module

    def unexpected(*args, **kwargs):
        pytest.fail("Capacity hint attempted despite unsupported hard pair rule")

    monkeypatch.setattr(legacy_module if engine == "v1" else generic_module,
                        "add_capacity_hint", unexpected)
    inputs = upper_floor_fixture()
    rules = split_quality_rules(engine)
    rules += [Rule(id="apart", shape="pair", mode="hard",
                   parameters={"left": "other-0", "right": "other-1", "relation": "apart"})
              if engine == "v1" else GenericRule(id="apart", engine="inter", mechanism="pair_relation",
                                                 mode="hard", targets=["other-0", "other-1"],
                                                 relation="apart")]
    plan = execute(engine, inputs, rules)
    assert plan.status == "optimal", plan.message
    assert not plan.not_seated


def test_lap_infant_and_inadequate_capacity_do_not_create_partial_hint():
    inputs = upper_floor_fixture()
    groups, adm = normalized(inputs)
    problem = Problem(**inputs, rules=split_quality_rules("v1"))
    # Even though the physical venue fits all guests, the clan has only one
    # allowed table. The helper must never emit a partial placement.
    bad = {**adm, "clan": {0}}
    assert suggest_capacity_hint(groups, problem.tables, {"clan"}, bad, problem) is None
    groups["clan"][0] = groups["clan"][0].model_copy(update={"requires_chair": False})
    assert suggest_capacity_hint(groups, problem.tables, {"clan"}, adm, problem) is None
