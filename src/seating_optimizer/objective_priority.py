"""Lexicographic CP-SAT optimization for operator-enabled split avoidance.

No duplicate scoring equation: this function optimizes the *same* model and
returns the final solver for the existing exact by-rule scoring evaluator.
"""
from __future__ import annotations

from dataclasses import dataclass
from time import perf_counter

from ortools.sat.python import cp_model


@dataclass(frozen=True)
class SplitOptimization:
    solver: cp_model.CpSolver
    status: int
    priority_proven: bool
    objective_points: int | None
    retained_first: bool
    seconds: float


def optimize_with_split_priority(model, scoring_terms, split_occupancy, config,
                                 solver_factory=None):
    """First minimize occupied split tables, then optimize ordinary rule points.

    Both searches use the same hard constraints. The second search adds a
    bound which the first feasible incumbent already satisfies. Retain that
    incumbent if the second search times out without a solution (or has
    only a worse one); it must not be reported as a score optimum. The
    returned point total evaluates the ordinary objective expression on the
    selected solution, never the first search's split-count objective value.
    """
    def create_solver(seconds):
        solver = solver_factory() if solver_factory else cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = max(0.01, seconds)
        solver.parameters.num_search_workers = config.workers
        solver.parameters.random_seed = config.random_seed
        return solver

    start = perf_counter()
    time_limit = config.time_limit_seconds
    priority_proven = True
    incumbent = None
    incumbent_points = None
    points = sum(scoring_terms)
    if split_occupancy:
        # The number of split parties is fixed for the request. Minimizing
        # total occupied tables is therefore exactly minimizing extra portions.
        target = sum(split_occupancy)
        model.Minimize(target)
        probe = create_solver(max(0.01, time_limit * 0.4))
        first = probe.Solve(model)
        if first in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            best = probe.Value(target)
            model.Add(target <= best)
            incumbent = probe
            incumbent_points = probe.Value(points)
            # A complete incumbent is a valid hint under the added bound.
            # Hints guide search; they do not add placement constraints or
            # change a user's rule weights. Existing hints are replaced.
            model.ClearHints()
            for index in range(len(model.Proto().variables)):
                variable = model.GetIntVarFromProtoIndex(index)
                model.AddHint(variable, probe.Value(variable))
        priority_proven = first == cp_model.OPTIMAL
    model.Maximize(points)
    remaining = max(0.01, time_limit - (perf_counter() - start))
    solver = create_solver(remaining)
    status = solver.Solve(model)
    result_points = (solver.Value(points)
                     if status in (cp_model.OPTIMAL, cp_model.FEASIBLE) else None)
    if incumbent is not None:
        if status == cp_model.UNKNOWN or (
                status == cp_model.FEASIBLE and result_points < incumbent_points):
            return SplitOptimization(incumbent, cp_model.FEASIBLE, priority_proven,
                                     incumbent_points, True, perf_counter() - start)
        if status == cp_model.INFEASIBLE or (
                status == cp_model.OPTIMAL and result_points < incumbent_points):
            raise RuntimeError("Ordinary-score search contradicts its feasible split incumbent")
    return SplitOptimization(solver, status, priority_proven, result_points,
                             False, perf_counter() - start)

def split_mixing_terms(model, split_groups, all_groups, tables_count, x, tag):
    """Per split family/table, count OTHER parties sharing that table.

    A party occupying only one table is not a split and incurs zero mixing
    penalty, even if it was permitted to split. Each pair is assessed from
    the point of view of the splittable party, with no hard-coded weight.
    """
    contributions=[]
    for gid in sorted(split_groups):
        used_count=sum(x[gid,j] for j in range(tables_count))
        actually_split=model.NewBoolVar(f"mix:{tag}:{gid}:split")
        model.Add(used_count>=2).OnlyEnforceIf(actually_split)
        model.Add(used_count<=1).OnlyEnforceIf(actually_split.Not())
        for j in range(tables_count):
            active=model.NewBoolVar(f"mix:{tag}:{gid}:table:{j}")
            model.AddBoolAnd([actually_split,x[gid,j]]).OnlyEnforceIf(active)
            model.AddBoolOr([actually_split.Not(),x[gid,j].Not(),active])
            others=sum(x[other,j] for other in all_groups if other!=gid)
            mixed=model.NewIntVar(0,len(all_groups)-1,f"mix:{tag}:{gid}:{j}:others")
            model.Add(mixed==others).OnlyEnforceIf(active)
            model.Add(mixed==0).OnlyEnforceIf(active.Not())
            contributions.append(mixed)
    return contributions
