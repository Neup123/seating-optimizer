"""Bounded deterministic all-guest packing to guide CP-SAT, never a plan.

A hint is merely an initial candidate. The existing constraint model is the
sole authority on feasibility, the objective, and the final assignments.
"""
from itertools import combinations
from time import perf_counter

from .models import chairs_needed


def suggest_capacity_hint(groups, tables, split_groups, admissible, problem,
                          *, deadline_seconds=0.1):
    """Return a complete guest-to-table-index hint, or nothing.

    Capacity and known hard-venue admissibility are sufficient to make this a
    useful starting point, not to certify a general seating plan. Complex
    manual and automatically adjacent split cases are left to CP-SAT. The
    bounded search has no option to skip or unseat a guest.
    """
    if problem.manual_instructions or problem.locked_guest_tables:
        return None
    if not set(split_groups) <= set(problem.splittable_groups):
        return None  # Automatic adjacent split topology is not modeled here.
    if len(groups) > 400 or len(tables) > 200 or any(not choices for choices in admissible.values()):
        return None
    if any(not guest.requires_chair for members in groups.values() for guest in members):
        return None  # Do not model lap-infant/person-level dependencies in the hint.
    if sum(t.capacity for t in tables) < sum(chairs_needed(g) for g in groups.values()):
        return None
    start = perf_counter()
    caps = [t.capacity for t in tables]
    result = {}

    def ordering(gid):
        return len(admissible[gid]), -chairs_needed(groups[gid]), gid

    split_order = sorted(split_groups, key=ordering)
    atomic = sorted((g for g in groups if g not in split_groups), key=ordering)
    # Tables are equivalent for this capacity search only when their residual
    # capacities AND every atomic group's admissibility signatures agree.
    signature = [tuple(i for i, g in enumerate(atomic) if j in admissible[g])
                 for j in range(len(tables))]
    seen = set()
    states = 0

    def assign_atomic(i):
        nonlocal states
        states += 1
        if states > 30000 or perf_counter() - start > deadline_seconds:
            return False
        if i == len(atomic):
            return True
        key = (i, tuple(sorted(zip(signature, caps))))
        if key in seen:
            return False
        seen.add(key)
        gid = atomic[i]
        demand = chairs_needed(groups[gid])
        equivalents = set()
        for j in sorted(admissible[gid], key=lambda j: (caps[j] - demand, tables[j].id)):
            if caps[j] < demand:
                continue
            equivalent = signature[j], caps[j]
            if equivalent in equivalents:
                continue
            equivalents.add(equivalent)
            caps[j] -= demand
            result[gid] = [(guest.id, j) for guest in groups[gid]]
            if assign_atomic(i + 1):
                return True
            caps[j] += demand
            result.pop(gid)
        return False

    def assign_split(i):
        if perf_counter() - start > deadline_seconds:
            return False
        if i == len(split_order):
            return assign_atomic(0)
        gid = split_order[i]
        members = groups[gid]
        demand = chairs_needed(members)
        viable = sorted(j for j in admissible[gid] if caps[j] > 0)
        if len(viable) > 30:
            return False
        # Try fewer occupied tables and tighter fits first, as a search hint
        # only. All scoring and proof still come from the configured rules.
        for count in range(1, len(viable) + 1):
            if perf_counter() - start > deadline_seconds:
                return False
            combinations_by_capacity = []
            for choices in combinations(viable, count):
                if perf_counter() - start > deadline_seconds:
                    return False
                total = sum(caps[j] for j in choices)
                if total >= demand:
                    combinations_by_capacity.append((total, choices))
                    if len(combinations_by_capacity) > 20000:
                        return False
            for _, choices in sorted(combinations_by_capacity):
                remaining = demand
                placements = []
                consumed = []
                for j in choices:
                    n = min(remaining, caps[j])
                    caps[j] -= n
                    remaining -= n
                    consumed.append((j, n))
                    placements.extend((guest.id, j)
                                      for guest in members[len(placements):len(placements) + n])
                result[gid] = placements
                if assign_split(i + 1):
                    return True
                for j, n in consumed:
                    caps[j] += n
                result.pop(gid)
        return False

    if assign_split(0):
        return {guest: j for placements in result.values() for guest, j in placements}
    return None


def add_capacity_hint(model, groups, tables, split_groups, admissible, problem, x, guest_at):
    """Apply (deduplicated) native hints without touching constraints or terms."""
    mapping = suggest_capacity_hint(groups, tables, split_groups, admissible, problem)
    if mapping is None:
        return False
    values = {}
    for gid, guests in groups.items():
        occupied = {mapping[g.id] for g in guests}
        for j in range(len(tables)):
            var = x[gid, j]
            values[var.Index()] = (var, int(j in occupied))
            for g in guests:
                var = guest_at[g.id, j]
                values[var.Index()] = (var, int(j == mapping[g.id]))
    for var, value in values.values():
        model.AddHint(var, value)
    return True
