# Split quality — lexicographic objective and proof status

The solver treats family cohesion as a **first-class optimization phase** when an active split-avoidance consideration is present. This avoids relying on an ordinary weight (which can be exceeded by another operator-configured preference) to protect a nearly absolute principle.

## Two-stage optimization

1. Find the lowest possible number of **occupied tables across automatically or explicitly splittable parties**, subject to all hard constraints, using CP-SAT. This is equivalent to the fewest extra family portions because the number of eligible split families is fixed.
2. If phase 1 found a feasible arrangement, constrain the number of occupied split tables to no more than its best known value.
3. Optimize the **original, fully rule-driven score** under that bound. The reported plan score and breakdown still use only the rule-instance contributions; no hidden points are inserted.

The feature is enabled only when the request includes an enabled legacy `split_penalty` rule or a v2 `intra/split_term` instance. Without such a rule, the existing single-pass objective remains unchanged.

## Proof and timeout semantics

The total requested solve-time budget is shared by both phases (nominally 40% for split-count proof, the remainder for score search). If the split phase proves **OPTIMAL**, its count is globally minimal among hard-feasible arrangements, regardless of ordinary weights, and phase 2 optimizes score within that count.

If phase 1 finds only **FEASIBLE**, the best count is a valid upper bound, but a lower count may exist. The final Plan must never claim lexicographic OPTIMAL, even if phase 2 proves its *restricted* score optimum; it returns FEASIBLE and explains that split priority is unproven. If the first phase finds no placement, the second phase reverts to searching the original hard-feasible model; a successful result must similarly never claim a proven split priority.

The first feasible assignment is retained as a fallback and supplied as a native CP-SAT solution hint to phase 2. A hint does not lock any table or alter rule weights. If phase 2 times out without a solution, or returns a feasible assignment with fewer ordinary points than the first, the earlier assignment is returned as **FEASIBLE**, not OPTIMAL. The displayed score is evaluated against the ordinary rule-point expression on the retained assignment, not the first phase's split-count objective. The operator receives an explicit message that the ordinary-score optimum is unproved; the split proof remains accurately qualified.

This preserves the distinction between UNKNOWN (search timed out without any feasible plan in either phase), INFEASIBLE (proven no hard-feasible arrangement) and FEASIBLE (valid but not proven globally best). A timeout does not select unseated guests.

## Bounded starting hint

When the operator enables split-priority scoring, the two solvers can try a deterministic all-guest capacity packing as a CP-SAT starting hint. It orders already permitted split families first by hard-venue admissibility and descending chair demand, then searches for ordinary whole-family placements using bounded best-fit backtracking. The helper does not score a rule, add a constraint, change a rule weight, or produce a plan or choose exclusions. If it cannot pack every guest within the bounds, it supplies no hint. Manual pins/decisions, automatically adjacent split families, lap infants, unsupported hard or staged rules, and very large search inputs skip the hint. CP-SAT remains authoritative for every constraint, objective, and feasibility/optimality claim.

**Synthetic load benchmark:** `PYTHONPATH=src:tests python scripts/benchmark_split_230.py` expands the checked-in 92-person incident subset to 230 guests and 19 tables with 230 chairs. It does not contain the original private incident corpus. The same 5-second/default-eight-worker benchmark timed out (UNKNOWN) before capacity hints; with hints both engines proved OPTIMAL, all 230 guests seated, 36-person clan assigned to three exclusive 12-chair tables, split score −2 and mixing score 0. Representative local runs took 0.640 seconds (v2) and 0.685 seconds (v1), not guaranteed production latency. The original-corpus replay and arbitrary larger events remain outside this synthetic proof.

## Relation to mixed-table quality

A split may still share tables with other parties if that satisfies hard constraints or improves secondary preferences. The lexicographic phase guarantees *fewest occupied portions*, not “no mixed tables”. Dedicated split mixing quality and the unit/weight of unwanted connections remain independently tracked in #62/#63. Do not describe mixed-table avoidance as already guaranteed.

## Verification

`tests/test_lexicographic_split_search.py` provides unrestricted v1 and generic v2 solver cases with a deliberately tiny split penalty (1) against 100,000-point preferences. The solver is free to choose two or three portions; it must choose two when that minimum is proven. It also tests that without the rule, ordinary scoring can choose three, demonstrating that the priority is genuinely enabled by an operator consideration.

**Coverage/exclusions:** validates lexicographic semantics for rule-enabled split counts and honest proof status. It does not prove the optimum within a 5-second runtime for every 230/300-guest event, guarantee un-mixed whole tables, or replace full-load performance acceptance.
