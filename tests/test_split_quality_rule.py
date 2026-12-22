"""Issue #62: the 36-person clan and original 12/14-chair arrangement."""
from copy import deepcopy

import pytest

from seating_optimizer import (
    FloorLayout, GenericProblem, GenericRule, Guest, Problem, Rule, SolverConfig,
    Table, TableDrawing, VenueLayout, Zone, migrate_instance, solve, solve_generic,
)
from seating_optimizer.split_quality import DEFAULT_SPLIT_TERMS
from test_split_upper_floor_integration import upper_floor_fixture


def clan_case():
    upper = [(f"U{i}", size, i * 120) for i, size in enumerate((14, 14, 14, 14, 12, 12, 12), 1)]
    # Isolated from the seven-table row: two nominally bigger tables in
    # separate components, each with a small adjacent table.
    upper += [("X1", 20, 1200), ("S1", 10, 1260), ("X2", 20, 1600), ("S2", 10, 1660)]
    tables = [Table(id=tid, zone_id="upper", capacity=capacity) for tid, capacity, _ in upper]
    tables += [Table(id=f"L{i}", zone_id="lower", capacity=14) for i in range(4)]
    layout = VenueLayout(floors=[
        FloorLayout(zone_id="upper", width=1800, height=150, tables=[
            TableDrawing(table_id=tid, x=x, y=0, width=40, height=40) for tid, _, x in upper
        ]),
        FloorLayout(zone_id="lower", width=600, height=150, tables=[
            TableDrawing(table_id=f"L{i}", x=i * 120, y=0, width=40, height=40) for i in range(4)
        ]),
    ])
    sizes = [8, 4, 2, 7, 7, 5, 5, 4, 5, 5, 4]
    parties = [("clan", 36), *((f"party-{i}", size) for i, size in enumerate(sizes))]
    guests = [Guest(id=f"{party}-{j}", name=f"{party} {j}", group_id=party,
                    attributes={"clan": party == "clan"})
              for party, size in parties for j in range(size)]
    constraints = [
        Rule(id="upper-only", shape="zone_restriction", mode="hard",
             parameters={"attribute": "clan", "value": True, "allowed_zones": ["upper"]}),
        # Of the two equally large adjacent triples, U1/U2/U3 is mixed.
        Rule(id="anchor", shape="pin", mode="hard", parameters={"target": "party-2", "table": "U1"}),
    ]
    inputs = dict(session_id="clan-36", zones=[Zone(id=z, name=z) for z in ("upper", "lower")],
                  tables=tables, layout=layout, guests=guests,
                  config=SolverConfig(time_limit_seconds=15, workers=4, random_seed=42))
    return inputs, constraints


def quality_rule(terms, *, enabled=True):
    return Rule(id="quality", name="Clan portion quality", shape="split_quality", mode="soft",
                parameters={"terms": deepcopy(terms)}, enabled=enabled)


def run(engine, inputs, rules):
    if engine == "v1":
        return solve(Problem(**inputs, rules=rules))
    return solve_generic(GenericProblem(**inputs, rules=[migrate_instance(r) for r in rules]))


@pytest.mark.parametrize("engine", ["v1", "v2"])
def test_clan_split_quality_priorities(engine):
    inputs, constraints = clan_case()
    terms = [term.model_dump() for term in DEFAULT_SPLIT_TERMS]
    # Prove earlier priorities dominate lower ones independently of points.
    terms[0]["weight"] = 2
    terms[2]["weight"] = 100
    plan = run(engine, inputs, [*constraints, quality_rule(terms)])
    assert plan.status == "optimal", plan.message
    assert {a.table_id for a in plan.assignments if a.group_id == "clan"} == {"U2", "U3", "U4"}
    assert sum(len(a.guest_ids) for a in plan.assignments) == len(inputs["guests"])
    assert plan.not_seated == []
    assert plan.score_breakdown[0].terms == {
        "extra_portions": -4, "portion_capacity": 42, "mixed_portions": 0,
    }
    assert plan.total_score == 38 == sum(plan.score_breakdown[0].terms.values())

    # Swap the order and flip size polarity. This now prefers the three
    # 12-chair tables over all larger adjacent sets.
    terms[1].update(polarity="penalty", priority=3)
    terms[2]["priority"] = 2
    changed = run(engine, inputs, [*constraints, quality_rule(terms)])
    assert changed.status == "optimal", changed.message
    assert {a.table_id for a in changed.assignments if a.group_id == "clan"} == {"U5", "U6", "U7"}
    assert changed.score_breakdown[0].terms == {
        "extra_portions": -4, "portion_capacity": -36, "mixed_portions": 0,
    }


@pytest.mark.parametrize("engine", ["v1", "v2"])
def test_moving_capacity_ahead_of_portion_count_changes_the_solution(engine):
    inputs, constraints = clan_case()
    terms = [term.model_dump() for term in DEFAULT_SPLIT_TERMS]
    terms[0]["priority"], terms[1]["priority"] = 2, 1
    plan = run(engine, inputs, [*constraints, quality_rule(terms)])
    assert plan.status == "optimal", plan.message
    assert {a.table_id for a in plan.assignments if a.group_id == "clan"} == {
        "U1", "U2", "U3", "U4", "U5", "U6", "U7",
    }
    assert plan.score_breakdown[0].terms["portion_capacity"] == 92


@pytest.mark.parametrize("engine", ["v1", "v2"])
def test_extra_portions_can_be_rewarded_and_rule_can_be_disabled(engine):
    inputs, constraints = clan_case()
    terms = [term.model_dump() for term in DEFAULT_SPLIT_TERMS]
    terms[0].update(polarity="reward", weight=3)
    enabled = run(engine, inputs, [*constraints, quality_rule(terms)])
    assert enabled.status == "optimal", enabled.message
    assert len([a for a in enabled.assignments if a.group_id == "clan"]) == 7
    assert enabled.score_breakdown[0].terms["extra_portions"] == 18

    disabled = run(engine, inputs, [*constraints, quality_rule(terms, enabled=False)])
    assert disabled.status in ("optimal", "feasible"), disabled.message
    assert disabled.score_breakdown == [] and disabled.total_score == 0


@pytest.mark.parametrize("engine", ["v1", "v2"])
def test_explicit_split_can_use_disconnected_tables_when_operator_locks_them(engine):
    inputs, constraints = clan_case()
    inputs["splittable_groups"] = ["clan"]
    inputs["locked_guest_tables"] = {f"clan-{i}": "X1" if i < 18 else "X2" for i in range(36)}
    terms = [term.model_dump() for term in DEFAULT_SPLIT_TERMS]
    plan = run(engine, inputs, [*constraints, quality_rule(terms)])
    assert plan.status == "optimal", plan.message
    assert {a.table_id for a in plan.assignments if a.group_id == "clan"} == {"X1", "X2"}
    assert plan.score_breakdown[0].terms["portion_capacity"] == 0


def test_quality_requires_one_valid_configuration_per_term_on_both_apis():
    terms = [term.model_dump() for term in DEFAULT_SPLIT_TERMS]
    terms[2]["metric"] = terms[0]["metric"]
    with pytest.raises(ValueError, match="one term each"):
        quality_rule(terms)
    with pytest.raises(ValueError, match="one term each"):
        GenericRule(id="duplicate", engine="intra", mechanism="split_quality",
                    mode="soft", split_terms=terms)


@pytest.mark.parametrize("engine", ["v1", "v2"])
@pytest.mark.parametrize(
    "capacity_priority, mixing_priority, mixing_polarity, capacity_points, mixed_points",
    [
        pytest.param(2, 3, "penalty", 42, -1, id="default-order"),
        pytest.param(3, 2, "penalty", 36, 0, id="mixing-first"),
        pytest.param(2, 3, "reward", 42, 2, id="mixing-reward"),
    ],
)
def test_original_36_guest_clan_respects_configured_preference(
    engine, capacity_priority, mixing_priority, mixing_polarity, capacity_points, mixed_points,
):
    """The seven-table, 92-chair case trades table size against mixing."""
    terms = [term.model_dump() for term in DEFAULT_SPLIT_TERMS]
    terms[1]["priority"] = capacity_priority
    terms[2].update(priority=mixing_priority, polarity=mixing_polarity)

    plan = run(engine, upper_floor_fixture(), [quality_rule(terms)])
    assert plan.status == "optimal", plan.message
    clan_tables = {a.table_id for a in plan.assignments if a.group_id == "clan"}
    if capacity_points == 42:
        assert clan_tables in ({"U1", "U2", "U3"}, {"U2", "U3", "U4"})
    else:
        assert clan_tables == {"U5", "U6", "U7"}

    other_tables = {a.table_id for a in plan.assignments if a.group_id != "clan"}
    assert len(clan_tables & other_tables) == abs(mixed_points)
    assert sum(len(a.guest_ids) for a in plan.assignments) == 92
    assert not plan.not_seated
    score, = plan.score_breakdown
    assert score.terms == {
        "extra_portions": -2, "portion_capacity": capacity_points, "mixed_portions": mixed_points,
    }
    assert plan.total_score == score.points == -2 + capacity_points + mixed_points
