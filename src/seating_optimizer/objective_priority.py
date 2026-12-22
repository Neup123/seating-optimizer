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
                                 solver_factory=None, *, ranked_terms=None):
    """Optimize configured priorities in order, then ordinary rule points.

    Keep a feasible incumbent across searches and share the solve time budget.
    A timed-out priority stage leaves the overall solution unproved.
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
    stages = []
    if split_occupancy:
        stages.append(-sum(split_occupancy))
    if ranked_terms:
        stages.extend(sum(ranked_terms[rank]) for rank in sorted(ranked_terms))
    stage_fraction = 0.6 if ranked_terms else 0.4
    for target in stages:
        model.Maximize(target)
        probe = create_solver(time_limit * stage_fraction / len(stages))
        status = probe.Solve(model)
        priority_proven &= status == cp_model.OPTIMAL
        if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            break
        best_solver = probe
        if incumbent is not None and incumbent.Value(target) > probe.Value(target):
            if status == cp_model.OPTIMAL:
                raise RuntimeError("Priority optimum contradicts the preceding feasible incumbent")
            best_solver = incumbent
        best = best_solver.Value(target)
        if ranked_terms:
            model.Add(target == best)
        else:
            # Preserve the original split rule's incumbent bound.
            model.Add(target >= best)
        incumbent = best_solver
        incumbent_points = incumbent.Value(points)
        model.ClearHints()
        for index in range(len(model.Proto().variables)):
            variable = model.GetIntVarFromProtoIndex(index)
            model.AddHint(variable, incumbent.Value(variable))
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
