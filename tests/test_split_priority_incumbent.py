"""Regression: a timeout in the secondary search must retain a valid plan."""
from __future__ import annotations

import pytest
from ortools.sat.python import cp_model

from seating_optimizer import (
    GenericProblem, GenericRule, Problem, Rule, SolverConfig, solve, solve_generic,
)
from seating_optimizer.objective_priority import optimize_with_split_priority
from test_lexicographic_split_search import fixture


@pytest.mark.parametrize("engine", ["legacy", "generic"])
@pytest.mark.parametrize("split_proof", [True, False])
def test_second_phase_timeout_keeps_a_feasible_all_guest_plan(monkeypatch, engine, split_proof):
    """Run the actual split search; force *only* the normal score phase to time out."""
    zones, tables, layout, guests, config = fixture()
    original_solve = cp_model.CpSolver.Solve
    calls = []

    def solve_one_phase(self, model):
        calls.append(model)
        if len(calls) == 1:
            status = original_solve(self, model)
            assert status == cp_model.OPTIMAL
            # A feasible incumbent exists either way; proof can be absent.
            return status if split_proof else cp_model.FEASIBLE
        assert len(calls) == 2, "unexpected solver call"
        return cp_model.UNKNOWN

    monkeypatch.setattr(cp_model.CpSolver, "Solve", solve_one_phase)
    args = dict(session_id="timeout", zones=zones, tables=tables, layout=layout,
                guests=guests, config=config)
    if engine == "legacy":
        split = Rule(id="split", shape="split_penalty", mode="soft", weight=11)
        # Reward guests seated at their preferred table.
        preference = Rule(id="preference", shape="table_property_need",
                          mode="soft", weight=7,
                          parameters={"attribute": "favorite", "value": "A", "property": "A"})
        plan = solve(Problem(**args, rules=[split, preference]))
    else:
        split = GenericRule(id="split", engine="intra", mechanism="split_term",
                            mode="soft", polarity="penalty", weight=11)
        # Charge guests NOT at their preferred table.
        preference = GenericRule(id="preference", engine="venue", mechanism="property_need",
                                 mode="soft", polarity="penalty", weight=7, property="A",
                                 criterion={"field": "favorite", "op": "==", "value": "A"})
        plan = solve_generic(GenericProblem(**args, rules=[split, preference]))

    assert len(calls) == 2
    assert plan.status == "feasible", plan.message
    assert {g.id for g in guests} == {g for a in plan.assignments for g in a.guest_ids}
    assert sum(len(a.guest_ids) for a in plan.assignments) == len(guests)
    assert not plan.not_seated and not plan.pending_groups
    assert len(plan.assignments) == 2     # Proven minimum occupancies in our small fixture.
    placements = {g: a.table_id for a in plan.assignments for g in a.guest_ids}
    expected = -11 + sum(
        7 * (placements[g.id] == "A") if engine == "legacy" else -7 * (placements[g.id] != "A")
        for g in guests if g.attributes["favorite"] == "A")
    assert plan.total_score == expected == sum(s.points for s in plan.score_breakdown)
    assert all(t.occupied <= t.capacity for t in plan.tables)
    assert "retained" in plan.message.lower()
    if not split_proof:
        assert "unproven" in plan.message.lower()


class TimedOutSolver(cp_model.CpSolver):
    def Solve(self, model):
        return cp_model.UNKNOWN


def test_without_any_incumbent_timeout_remains_unknown():
    model = cp_model.CpModel()
    left, right = model.NewBoolVar("left"), model.NewBoolVar("right")
    model.Add(left + right >= 1)
    result = optimize_with_split_priority(
        model, [left + right], [left, right], SolverConfig(workers=1),
        solver_factory=TimedOutSolver)
    assert result.status == cp_model.UNKNOWN
    assert not result.priority_proven
    assert result.objective_points is None


def test_second_phase_receives_complete_valid_hint_and_can_improve_normal_score():
    model = cp_model.CpModel()
    left, right = model.NewBoolVar("left"), model.NewBoolVar("right")
    model.Add(left + right >= 1)

    class InspectHintSolver(cp_model.CpSolver):
        def Solve(self, model):
            hint = model.Proto().solution_hint
            assert list(hint.vars) == [left.Index(), right.Index()]
            assert sum(hint.values) == 1
            return super().Solve(model)

    pool = iter([cp_model.CpSolver(), InspectHintSolver()])
    result = optimize_with_split_priority(
        model, [3 * left, 7 * right, -20], [left, right],
        SolverConfig(workers=1), solver_factory=lambda: next(pool))
    assert result.status == cp_model.OPTIMAL
    assert result.priority_proven
    assert not result.retained_first
    assert result.objective_points == -13
    assert result.solver.Value(right) == 1


def test_worse_feasible_secondary_result_does_not_replace_saved_incumbent():
    model = cp_model.CpModel()
    left, right = model.NewBoolVar("left"), model.NewBoolVar("right")
    model.Add(left + right >= 1)

    class FirstHighSolver(cp_model.CpSolver):
        def Solve(self, model):
            # Real feasible minimum split solution on a clone (one portion).
            candidate = model.Clone()
            candidate.Add(right == 1)
            return super().Solve(candidate)

    class SecondLowSolver(cp_model.CpSolver):
        def Solve(self, model):
            # Simulate a time-limited positive result, but with fewer points.
            candidate = model.Clone()
            candidate.Add(left == 1)
            assert super().Solve(candidate) == cp_model.OPTIMAL
            return cp_model.FEASIBLE

    pool = iter([FirstHighSolver(), SecondLowSolver()])
    result = optimize_with_split_priority(
        model, [3 * left, 7 * right, -20], [left, right],
        SolverConfig(workers=1), solver_factory=lambda: next(pool))
    assert result.status == cp_model.FEASIBLE
    assert result.priority_proven and result.retained_first
    assert result.objective_points == -13
    assert result.solver.Value(right) == 1
