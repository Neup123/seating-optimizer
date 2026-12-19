"""Reproduce the 92-person incident subset + synthetic 138-person ground expansion.
Not a replay of the missing private original 230-person event.
"""
import json
from time import perf_counter

from seating_optimizer import GenericProblem, Problem, solve, solve_generic
from test_split_upper_floor_integration import synthetic_230_fixture, split_quality_rules

for engine in ("v2", "v1"):
    d = synthetic_230_fixture()
    rules = split_quality_rules(engine, upper_only=True)
    start = perf_counter()
    result = (solve_generic(GenericProblem(**d, rules=rules)) if engine == "v2"
              else solve(Problem(**d, rules=rules)))

    print(json.dumps({
        "engine":engine, "guests":len(d["guests"]), "tables":len(d["tables"]),
        "chairs":sum(t.capacity for t in d["tables"]), "config":d["config"].model_dump(),
        "status":result.status, "score":result.total_score,
        "message":result.message, "elapsed":perf_counter()-start,
        "seated":sum(len(a.guest_ids) for a in result.assignments),
        "not_seated":len(result.not_seated), "pending":len(result.pending_groups),
        "clan_portions":[[a.table_id,len(a.guest_ids)] for a in result.assignments if a.group_id=='clan']
    }), flush=True)
