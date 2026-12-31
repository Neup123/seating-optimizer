"""CP-SAT seating solver. No HTTP, persistence, global mutable state or UI."""
from __future__ import annotations

from collections import defaultdict
from itertools import combinations
from time import perf_counter

from ortools.sat.python import cp_model

from .objective_priority import optimize_with_split_priority, split_mixing_terms
from .split_quality import add_split_quality, fixed_split_quality, split_quality_expressions, split_terms
from .capacity_hint import add_capacity_hint
from .adjacency import together_clusters, neighbouring_tables, largest_connected_capacity
from .display import counted, distinct_party_name, party_name_for
from .models import (Assignment, Compromise, NotSeatedGroup, PatternMatch, Plan,
                     PriorityMark, Problem, Reason, ScoreItem, TableUsage,
                     validate_plan_lifecycle, transition_plan_status, chairs_needed)
from .pattern_rules import add_pattern_match, pattern_matches, pattern_description, validate_pattern
from .attributes import attribute_values
from .generic_rules import (PROPERTY_SCOPES, PROPERTY_MATCHES, Criterion,
                            placement_property_matches, criterion_pairs_for_rule,
                            same_criterion_pair_count, guest_tokens, match_guest)


def _group_id(guest):
    return guest.group_id if guest.group_id is not None else "guest:" + guest.id


def _matched(guest, rule):
    p = rule.parameters
    values = attribute_values(guest.attributes.get(p["attribute"]))
    # Retain v1 scalar text coercion while supporting exact comma tokens.
    return bool(values) and ("value" not in p or any(
        str(value).casefold() == str(p["value"]).strip().casefold() for value in values
    ))


def _has_table_property(table, name: str) -> bool:
    """Historical tag-only table predicate."""
    return placement_property_matches(table, {}, name, priority_marker=False)


def _legacy_property_matches(table, zones, rule) -> bool:
    p = rule.parameters
    return placement_property_matches(
        table, zones, p["property"], scope=p.get("property_scope", "table"),
        match=p.get("property_match", "present"), priority_marker=False,
    )


def _legacy_place_label(table, zones, rule):
    if rule.parameters.get("property_scope", "table") == "floor":
        return "floor " + (zones[table.zone_id].name or table.zone_id)
    return "table " + table.id


def _legacy_property_phrase(rule):
    p = rule.parameters
    # Retain historical table-present wording by default.
    if p.get("property_match", "present") == "present":
        return "has property " + p["property"]
    return "does not have property " + p["property"]


def _values(guest, rule):
    key = rule.parameters["attribute"]
    if key not in guest.attributes:
        return []
    val = str(guest.attributes[key])
    return [val] if "value" not in rule.parameters or str(rule.parameters["value"]) == val else []


def _multitag_pair_rule(guests, rule):
    """Reuse the v2 token-pair meaning on newly multivalued legacy attributes.

    Historical consistently-spelled scalar-only v1 configurations keep
    their original optimized path. Case-variant tags follow the same newly
    explicit normalized token identity; one pair never scores twice.
    """
    field = rule.parameters["attribute"]
    all_values = [attribute_values(guest.attributes.get(field)) for guest in guests]
    text_values = {part for values in all_values for part in values if isinstance(part, str)}
    expected = rule.parameters.get("value")
    case_variants = len({part.casefold() for part in text_values}) != len(text_values)
    filter_variant = isinstance(expected, str) and any(
        part != expected and part.casefold() == expected.strip().casefold() for part in text_values
    )
    if not (any(len(values) > 1 for values in all_values) or case_variants or filter_variant):
        return None
    from .rule_migration import migrate_instance
    return migrate_instance(rule)


def _add_multitag_pair_terms(model, rule, guests, guest_at, table_count, terms, guard):
    criterion = Criterion.model_validate(rule.criterion)
    known = [g for g in guests if guest_tokens(g, criterion.field)]
    if rule.mode == "hard":
        for first, second in criterion_pairs_for_rule(known, rule, within=False):
            for j in range(table_count):
                if rule.polarity == "reward":
                    model.Add(guest_at[first.id, j] == guest_at[second.id, j]).OnlyEnforceIf(guard())
                else:
                    model.Add(guest_at[first.id, j] + guest_at[second.id, j] <= 1).OnlyEnforceIf(guard())
        return
    selected = [g for g in known if match_guest(g, criterion)]
    selected_ids = {g.id for g in selected}
    others = [g for g in known if g.id not in selected_ids]
    for j in range(table_count):
        cache = {}
        def pair_count(members):
            key = tuple(sorted(g.id for g in members))
            if len(key) < 2:
                return 0
            if key not in cache:
                limit = len(key)
                count = model.NewIntVar(0, limit, f"tagcount:{rule.id}:{j}:{len(cache)}")
                model.Add(count == sum(guest_at[g, j] for g in key))
                points = model.NewIntVar(0, limit * (limit - 1) // 2, f"tagpairs:{rule.id}:{j}:{len(cache)}")
                model.AddElement(count, [i * (i - 1) // 2 for i in range(limit + 1)], points)
                cache[key] = points
            return cache[key]
        def same(members):
            return same_criterion_pair_count(members, criterion, pair_count)
        if rule.polarity == "reward":
            terms.append(rule.weight * same(selected))
        else:
            terms.append(-rule.weight * (pair_count(known) - same(known) -
                                         pair_count(others) + same(others)))


def _report_multitag_pairs(rule, guests, guest_placed, tables, reasons, table_reasons,
                           split_groups, compromises):
    sign = 1 if rule.polarity == "reward" else -1
    relevant = list(criterion_pairs_for_rule(guests, rule, within=False))
    colocated = [(first, second) for first, second in relevant
                 if guest_placed[first.id] == guest_placed[second.id]]
    if rule.mode == "hard":
        # Relevant hard pairs were actually satisfied by solver constraints.
        for first, second in relevant:
            for guest in (first, second):
                gid, j = _group_id(guest), guest_placed[guest.id]
                holder = table_reasons[gid, j] if gid in split_groups else reasons[gid]
                if all(reason.rule_id != rule.id for reason in holder):
                    holder.append(Reason(rule_id=rule.id,
                                         description="Matched required attribute pairing.", points=0))
        return 0

    by_party = defaultdict(float)
    by_table = defaultdict(int)
    for first, second in colocated:
        j = guest_placed[first.id]
        by_table[j] += 1
        for guest in (first, second):
            gid = _group_id(guest)
            by_party[gid, j if gid in split_groups else None] += sign * rule.weight / 2
    for (gid, j), share in by_party.items():
        holder = table_reasons[gid, j] if j is not None else reasons[gid]
        holder.append(Reason(
            rule_id=rule.id,
            description="Shared or conflicting relevant attribute tokens, counted once per guest pair.",
            points=share,
        ))
    score = sign * rule.weight * len(colocated)
    if rule.polarity == "penalty":
        for j, count in by_table.items():
            compromises.append(Compromise(rule_id=rule.id,
                description=f"{count} conflicting attribute pair(s) at table {tables[j].id}.",
                lost_points=rule.weight * count))
    elif len(relevant) > len(colocated):
        compromises.append(Compromise(rule_id=rule.id,
            description="Matching attribute pairs are split across tables.",
            lost_points=rule.weight * (len(relevant) - len(colocated))))
    return score


def _allowed_zones(rule):
    p = rule.parameters
    zones = p.get("allowed_zones", [p["zone"]] if "zone" in p else None)
    if not isinstance(zones, list) or not zones or not all(isinstance(z, str) for z in zones):
        raise ValueError(f"Rule {rule.id}: zone restriction requires allowed_zones or zone")
    return set(zones)


def _zone_companionship_penalties(model, rule, group_ids, tables, x):
    """Exact CP-SAT lone-zone flags, counting distinct groups rather than seats.

    A group occupying several tables on one floor is one group, including a
    previously permitted split. No new split permission or hard constraints.
    Return an objective indicator for each penalized zone.
    """
    zone_tables = defaultdict(list)
    for index, table in enumerate(tables):
        zone_tables[table.zone_id].append(index)
    if len(zone_tables) < 2:
        return []

    present = {}
    for zone_id, indices in zone_tables.items():
        for gid in group_ids:
            occupancy = [x[gid, index] for index in indices]
            if len(occupancy) == 1:
                present[gid, zone_id] = occupancy[0]
            else:
                flag = model.NewBoolVar(f"companion:{rule.id}:{gid}:{zone_id}:present")
                model.AddMaxEquality(flag, occupancy)
                present[gid, zone_id] = flag

    excluded = set(rule.parameters.get("exclude_groups", []))
    penalties = []
    for zone_id in zone_tables:
        group_count = sum(present[gid, zone_id] for gid in group_ids)
        outside_count = sum(present[gid, other] for other in zone_tables
                            if other != zone_id for gid in group_ids)
        one_group = model.NewBoolVar(f"companion:{rule.id}:{zone_id}:one")
        model.Add(group_count == 1).OnlyEnforceIf(one_group)
        model.Add(group_count != 1).OnlyEnforceIf(one_group.Not())
        elsewhere = model.NewBoolVar(f"companion:{rule.id}:{zone_id}:elsewhere")
        model.Add(outside_count >= 1).OnlyEnforceIf(elsewhere)
        model.Add(outside_count == 0).OnlyEnforceIf(elsewhere.Not())
        eligible = [present[gid, zone_id] for gid in group_ids if gid not in excluded]
        if not eligible:
            continue
        included = model.NewBoolVar(f"companion:{rule.id}:{zone_id}:included")
        model.Add(sum(eligible) >= 1).OnlyEnforceIf(included)
        model.Add(sum(eligible) == 0).OnlyEnforceIf(included.Not())
        penalized = model.NewBoolVar(f"companion:{rule.id}:{zone_id}:lone")
        model.AddMultiplicationEquality(penalized, [one_group, elsewhere, included])
        penalties.append(penalized)
    return penalties


def _prepare(problem):
    groups = defaultdict(list)
    for guest in problem.guests:
        groups[_group_id(guest)].append(guest)
    groups = dict(groups)
    lookup = {}
    for gid, guests in groups.items():
        lookup[gid] = gid
        for guest in guests:
            if guest.id in lookup and lookup[guest.id] != gid:
                raise ValueError(f"Ambiguous target {guest.id}")
            lookup[guest.id] = gid
            if guest.name in lookup and lookup[guest.name] != gid:
                raise ValueError(f"Ambiguous target {guest.name}")
            lookup[guest.name] = gid
    tables = {t.id: t for t in problem.tables}
    zones = {z.id for z in problem.zones}
    for rule in problem.rules:
        p = rule.parameters
        try:
            if rule.shape in ("attribute_grouping", "zone_restriction", "table_property_need"):
                if not isinstance(p["attribute"], str) or not p["attribute"]:
                    raise ValueError("nonempty attribute required")
            if rule.shape == "zone_restriction":
                if not _allowed_zones(rule) <= zones:
                    raise ValueError("unknown zone")
            if rule.shape == "table_property_need":
                if not isinstance(p["property"], str) or not p["property"].strip():
                    raise ValueError("nonempty table or floor property required")
                if (p.get("property_scope", "table") not in PROPERTY_SCOPES or
                        p.get("property_match", "present") not in PROPERTY_MATCHES):
                    raise ValueError("Unknown placement property scope or match")
            if rule.shape == "pair":
                if p["left"] not in lookup or p["right"] not in lookup:
                    raise ValueError("unknown guest/group target")
                if p["relation"] not in ("together", "apart"):
                    raise ValueError("relation must be together or apart")
            if rule.shape == "pin":
                if p["target"] not in lookup or p["table"] not in tables:
                    raise ValueError("unknown target or table")
            if rule.shape == "global_pattern":
                validate_pattern(p, rule_id=rule.id)
            if rule.shape == "tiered_placement":
                if p["target"] not in lookup:
                    raise ValueError("unknown guest/group target")
                for tier in p["tiers"]:
                    if set(tier.get("zones", [])) - set(zones):
                        raise ValueError("unknown tier zone")
                    if set(tier.get("tables", [])) - set(tables):
                        raise ValueError("unknown tier table")
            if rule.shape == "zone_companionship":
                unknown = set(p.get("exclude_groups", [])) - set(groups)
                if unknown:
                    raise ValueError(
                        f"Rule {rule.id}: unknown excluded group(s): {', '.join(sorted(unknown))}")
        except (KeyError, TypeError) as exc:
            raise ValueError(f"Rule {rule.id}: missing or invalid parameter: {exc}") from exc
    return groups, lookup


def _capacity_obstruction(groups, tables, splittable=frozenset()):
    """A sufficient (not guessed) capacity/party-packing explanation, if available."""
    sizes = [chairs_needed(members) for gid, members in groups.items() if gid not in splittable]
    guests = sum(chairs_needed(members) for members in groups.values())
    if not guests:
        return None
    chairs = sum(table.capacity for table in tables)
    if guests > chairs:
        return (f"Not enough chairs: {counted(guests, 'guest')} need seats, but only {counted(chairs, 'chair')} "
                f"are available across {counted(len(tables), 'table')} (short by {guests - chairs}).")
    if not sizes:
        return None
    largest = max(sizes)
    max_table = max(table.capacity for table in tables)
    if largest > max_table:
        return (f"Party too large — not achievable: an atomic group of {largest} cannot be "
                f"split across tables, but the largest table seats only {max_table}.")
    if not splittable and len({table.capacity for table in tables}) == 1:
        capacity = tables[0].capacity
        # Parties above half a table cannot share with each other or with
        # exactly-half-table parties. Two half-table parties can share.
        large = sum(2 * size > capacity for size in sizes)
        half = sum(2 * size == capacity for size in sizes)
        minimum_tables = large + (half + 1) // 2
        if minimum_tables > len(tables):
            return (f"Party packing: at least {minimum_tables} tables of {capacity} chairs "
                    f"are needed for these {counted(len(sizes), 'party', 'parties')} ({counted(guests, 'guest')}), "
                    f"but only {counted(len(tables), 'table')} ({counted(chairs, 'chair')}) are available. "
                    "Unused chairs at different tables cannot be combined while parties stay together.")
    return None


def _party_packing_summary(groups, tables):
    guests = sum(len(members) for members in groups.values())
    chairs = sum(table.capacity for table in tables)
    return (f"Party packing: {counted(len(groups), 'party', 'parties')} ({counted(guests, 'guest')}) cannot be placed "
            f"at {counted(len(tables), 'table')} ({counted(chairs, 'chair')}) while keeping each party together. "
            "Reconsider table sizes/counts or party grouping; total chairs alone do not guarantee a fit.")


def _conflicting_rules(model, assumptions, problem):
    """Use a single-worker feasibility solve for a useful assumption core.

    Optimizing or running multiple workers can return *all* assumptions, including
    irrelevant ones. Return None if the diagnostic solve cannot prove a core.
    """
    if not assumptions:
        return []
    model.clear_objective()
    diagnostic = cp_model.CpSolver()
    diagnostic.parameters.num_search_workers = 1
    diagnostic.parameters.max_time_in_seconds = min(problem.config.time_limit_seconds, 5.0)
    diagnostic.parameters.random_seed = problem.config.random_seed
    if diagnostic.Solve(model) != cp_model.INFEASIBLE:
        return None
    names = {lit.Index(): name for name, lit in assumptions.items()}
    return [names[int(index)] for index in diagnostic.SufficientAssumptionsForInfeasibility()
            if int(index) in names]


def _tier_table_sets(rule, tables):
    """One union per explicit tier, then an implicit last-resort tier.

    The fallback preserves the meaning of preference (not a hard exclusion).
    Zones/floors are represented by the existing zone_id; individual tables
    can be mixed into a tier without any venue-specific code.
    """
    ranked = []
    covered = set()
    for tier in rule.parameters["tiers"]:
        zones = set(tier.get("zones", []))
        named_tables = set(tier.get("tables", []))
        permitted = {j for j, table in enumerate(tables)
                     if table.zone_id in zones or table.id in named_tables}
        ranked.append(permitted)
        covered.update(permitted)
    remainder = set(range(len(tables))) - covered
    if remainder:
        ranked.append(remainder)
    return ranked


def _resolve_tiered_stages(model, problem, groups, lookup, tables, x, assumptions, split_groups):
    """Exact lexicographic placement checks, not a weighted score surrogate.

    Each rule instance is resolved in its input order. Probe with ALL active
    hard assumptions and previously locked tier decisions. Only an infeasible
    proof permits trying the next tier; UNKNOWN never licenses overflow.

    A tier is accepted only if the whole group occupies ONE table within it.
    Thus an eight-person group cannot consume five slots on the preferred
    floor and spill three to a lower tier. When no whole-table solution exists
    for a split-authorized group, permit the legacy split mechanism only then:
    first seek a split confined to one tier; only if no tier works fall back
    to the existing solver's explicit/oversize split rules.
    """
    selection = {}
    tier_rules = [rule for rule in problem.rules if rule.shape == "tiered_placement"]
    if not tier_rules:
        return selection, False

    def feasible_probe(conditions, label):
        guard = model.NewBoolVar("tier-probe:" + label)
        for expression, value in conditions:
            model.Add(expression == value).OnlyEnforceIf(guard)
        # A CpModel can hold different assumption sets for successive probes.
        # Preserve the diagnostics' hard guards and remove only this temporary
        # candidate afterwards.
        model.ClearAssumptions()
        for lit in assumptions.values():
            model.AddAssumption(lit)
        model.AddAssumption(guard)
        checker = cp_model.CpSolver()
        checker.parameters.max_time_in_seconds = problem.config.time_limit_seconds
        checker.parameters.num_search_workers = problem.config.workers
        checker.parameters.random_seed = problem.config.random_seed
        status = checker.Solve(model)
        model.ClearAssumptions()
        for lit in assumptions.values():
            model.AddAssumption(lit)
        return status

    for rule in tier_rules:
        gid = lookup[rule.parameters["target"]]
        ranked = _tier_table_sets(rule, tables)
        size = chairs_needed(groups[gid])
        locked = False
        for rank, permitted in enumerate(ranked, 1):
            # No whole group can fit if every table is individually too small.
            viable = {j for j in permitted if tables[j].capacity >= size}
            if not viable:
                continue
            conditions = [(sum(x[gid, j] for j in range(len(tables)) if j not in viable), 0),
                          (sum(x[gid, j] for j in viable), 1)]
            status = feasible_probe(conditions, f"{rule.id}:whole:{rank}")
            if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
                for expression, value in conditions:
                    model.Add(expression == value)
                selection[rule.id] = (rank, "whole")
                locked = True
                break
            if status != cp_model.INFEASIBLE:
                return selection, True
        if locked or gid not in split_groups:
            continue
        # Explicit/oversized split fallback is preserved, but NEVER preferred
        # over a feasible whole placement in a later tier.
        for rank, permitted in enumerate(ranked, 1):
            if sum(tables[j].capacity for j in permitted) < size:
                continue
            conditions = [(sum(x[gid, j] for j in range(len(tables)) if j not in permitted), 0)]
            status = feasible_probe(conditions, f"{rule.id}:split:{rank}")
            if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
                for expression, value in conditions:
                    model.Add(expression == value)
                selection[rule.id] = (rank, "legacy split")
                locked = True
                break
            if status != cp_model.INFEASIBLE:
                return selection, True
        if not locked:
            # This is a genuinely permitted split with no single-tier fit.
            # Do not invent any new way for a family to split; the original
            # CP-SAT model remains authoritative for that exceptional case.
            selection[rule.id] = (None, "legacy split")
    return selection, False


def _solve_core(problem: Problem) -> Plan:
    """Solve one seating stage with the existing CP-SAT engine and rule objective."""
    start = perf_counter()
    # An off rule is absent from *all* solver phases: parameter validation,
    # linked-family and split preprocessing, hard constraints, score terms,
    # conflict diagnostics, per-party reasons, and score breakdown.
    # Preserve the caller's original rule records for exact re-enabling.
    if any(not rule.enabled for rule in problem.rules):
        problem = problem.model_copy(update={
            "rules": [rule for rule in problem.rules if rule.enabled]
        })
    groups, lookup = _prepare(problem)
    # Resolve identity across the ENTIRE party, never from its first member.
    # This also protects direct API solve payloads that bypass the importer.
    group_names = {}
    for gid, members in groups.items():
        names = [guest.name for guest in members]
        label = distinct_party_name(gid, [guest.group_name for guest in members], names)
        # Manual/API single-person registrations need the same display
        # identity as imported registrations, even without group_name metadata.
        if not label and len(members) == 1:
            registered = names[0].strip()
            if registered and not registered.casefold().startswith(("registration:", "guest:")):
                label = registered
        group_names[gid] = label
    def group_name(gid):
        members = groups[gid]
        return party_name_for(gid, group_names[gid], [guest.name for guest in members])

    tables = problem.tables
    zones_by_id = {zone.id: zone for zone in problem.zones}
    # Linked clusters retain their original venue-wide atomic fallback threshold.
    maximum_table = max(table.capacity for table in tables)
    # Eligibility is relative to each party's HARD-ADMISSIBLE tables, not
    # the single largest table in an unrelated/forbidden floor (issue #56).
    # Reuse the same candidate set for connected-capacity diagnostics.
    linked = {
        lookup[target] for rule in problem.rules
        if rule.shape == "pair" and rule.parameters["relation"] == "together"
        for target in (rule.parameters["left"], rule.parameters["right"])
    }
    explicit_split = set(problem.splittable_groups) | {
        i.group_id for i in problem.manual_instructions if i.allow_split
    }
    admissible_by_group, blockers_by_group = {}, {}
    for gid, members in groups.items():
        admissible, blockers = set(range(len(tables))), []
        for rule in problem.rules:
            if rule.mode != "hard":
                continue
            p = rule.parameters
            if rule.shape == "zone_restriction" and any(_matched(guest, rule) for guest in members):
                admissible &= {j for j, table in enumerate(tables)
                               if table.zone_id in _allowed_zones(rule)}
                blockers.append(rule.id)
            elif rule.shape == "table_property_need" and any(_matched(guest, rule) for guest in members):
                admissible &= {j for j, table in enumerate(tables)
                               if _legacy_property_matches(table, zones_by_id, rule)}
                blockers.append(rule.id)
            elif rule.shape == "pin" and lookup[p["target"]] == gid:
                admissible &= {j for j, table in enumerate(tables) if table.id == p["table"]}
                blockers.append(rule.id)
        admissible_by_group[gid] = admissible
        blockers_by_group[gid] = blockers
    # Explicit operator-authorized splits may use separate free blocks. The
    # automatic exception requires connected drawings on one permitted floor.
    adjacent_split = {
        gid for gid, members in groups.items()
        if gid not in linked and gid not in explicit_split and admissible_by_group[gid] and
        chairs_needed(members) > max(tables[j].capacity for j in admissible_by_group[gid])
    }
    split_groups = adjacent_split | explicit_split
    neighbours = neighbouring_tables(problem.layout, tables)
    for gid in sorted(adjacent_split):
        admissible = admissible_by_group[gid]
        blockers = blockers_by_group[gid]
        reachable = {j: neighbours[j] & admissible for j in admissible}
        if largest_connected_capacity(reachable, tables) < chairs_needed(groups[gid]):
            detail = (f" Hard rules limiting usable tables: {', '.join(blockers)}."
                      if blockers else "")
            return Plan(
                session_id=problem.session_id, status="infeasible",
                conflicting_constraints=([f"rule:{rule_id}" for rule_id in blockers] +
                    [f"Party too large — not achievable: group {group_name(gid)} has {counted(len(groups[gid]), 'guest')}; "
                     "no single table fits, and no connected adjacent-table "
                     "set on one drawn floor has sufficient permitted capacity." + detail]),
                message=("These hard rules cannot all be satisfied: the group exceeds the capacity of permitted adjacent tables." if blockers else
                         "The oversized group cannot be seated at adjacent tables."),
                solve_seconds=perf_counter() - start, layout=problem.layout, manual_instructions=problem.manual_instructions,
            )
    proven_obstruction = _capacity_obstruction(groups, tables, split_groups)
    if proven_obstruction:
        return Plan(
            session_id=problem.session_id, status="infeasible",
            conflicting_constraints=[proven_obstruction],
            message="No seating arrangement is possible with the available table capacities and party sizes.",
            solve_seconds=perf_counter() - start, layout=problem.layout, manual_instructions=problem.manual_instructions,
        )
    model = cp_model.CpModel()
    ids = list(groups)
    n = len(tables)
    # x is table occupancy. For ordinary groups it remains the original
    # exactly-one-table Boolean; only the permitted oversized lone groups
    # allocate their guests individually, preserving each guest identity.
    x = {(gid, j): model.NewBoolVar(f"x:{gid}:{tables[j].id}") for gid in ids for j in range(n)}
    guest_at = {}
    loc = {}
    for gid in ids:
        if gid in split_groups:
            for guest in groups[gid]:
                for j in range(n):
                    guest_at[guest.id, j] = model.NewBoolVar(f"guest:{guest.id}:{tables[j].id}")
                model.Add(sum(guest_at[guest.id, j] for j in range(n)) == 1)
            # Lap infants in a split party stay at the same table as a chair-using
            # member; their presence cannot create an extra table portion.
            anchor_guest = next((g for g in groups[gid] if g.requires_chair), None)
            if anchor_guest is not None:
                for infant in (g for g in groups[gid] if not g.requires_chair):
                    for j in range(n):
                        model.Add(guest_at[infant.id, j] == guest_at[anchor_guest.id, j])
            for j in range(n):
                count = sum(guest_at[guest.id, j] for guest in groups[gid])
                model.Add(count >= x[gid, j])
                model.Add(count <= len(groups[gid]) * x[gid, j])
        else:
            model.Add(sum(x[gid, j] for j in range(n)) == 1)
            loc[gid] = model.NewIntVar(0, n - 1, f"table:{gid}")
            model.Add(loc[gid] == sum(j * x[gid, j] for j in range(n)))
            for guest in groups[gid]:
                for j in range(n):
                    guest_at[guest.id, j] = x[gid, j]

    assumptions = {}

    def hard(name):
        if name not in assumptions:
            lit = model.NewBoolVar(name)
            model.AddAssumption(lit)
            assumptions[name] = lit
        return assumptions[name]

    seats = {}
    for j, table in enumerate(tables):
        seats[j] = sum(guest_at[guest.id, j] for guest in problem.guests if guest.requires_chair)
        model.Add(seats[j] <= table.capacity)  # Physical limits are unconditional, not diagnostic assumptions.

    # Existing linked-cluster exception: distinct groups stay atomic and may
    # use connected adjacent tables only if no single table fits the cluster.
    # A Boolean enables adjacency for soft requests (and earns their pair points);
    # hard together requests force that Boolean via diagnostic assumptions.
    fallback_by_rule = {}
    for cluster_index, (members, cluster_rules) in enumerate(
            together_clusters(ids, lookup, problem.rules)):
        party_size = sum(chairs_needed(groups[gid]) for gid in members)
        if party_size <= maximum_table:
            continue  # Same table remains the only qualifying together outcome.
        compulsory = [rule for rule in cluster_rules if rule.mode == "hard"]
        if compulsory and largest_connected_capacity(neighbours, tables) < party_size:
            return Plan(
                session_id=problem.session_id, status="infeasible",
                conflicting_constraints=[
                    f"Not achievable: together-linked party of {counted(party_size, 'person', 'people')} has "
                    "no connected adjacent-table cluster on a single drawn floor "
                    "with enough chairs. Keep each group whole and adjust the layout."
                ],
                message="The requested adjacent-table fallback cannot fit on this layout.",
                solve_seconds=perf_counter() - start, layout=problem.layout, manual_instructions=problem.manual_instructions,
            )
        active = model.NewBoolVar(f"adjacent-fallback:{cluster_index}")
        for rule in compulsory:
            model.Add(active == 1).OnlyEnforceIf(hard(f"rule:{rule.id}"))
        for rule in cluster_rules:
            fallback_by_rule[rule.id] = (active, party_size, members)
        # The occupied table subset must be connected. Pick exactly one root,
        # and give every other occupied table an edge from a lower-rank parent;
        # strictly increasing ranks exclude disconnected cycles.
        occupied = {}
        roots = {}
        ranks = {}
        incoming = {j: [] for j in range(n)}
        for j in range(n):
            count = sum(x[gid, j] for gid in members)
            occupied[j] = model.NewBoolVar(f"fallback-used:{cluster_index}:{j}")
            roots[j] = model.NewBoolVar(f"fallback-root:{cluster_index}:{j}")
            ranks[j] = model.NewIntVar(0, n, f"fallback-rank:{cluster_index}:{j}")
            model.Add(count >= 1).OnlyEnforceIf([active, occupied[j]])
            model.Add(count == 0).OnlyEnforceIf([active, occupied[j].Not()])
            model.Add(roots[j] <= occupied[j]).OnlyEnforceIf(active)
            model.Add(ranks[j] == 0).OnlyEnforceIf([active, roots[j]])
        for i, neighbours_of_i in neighbours.items():
            for j in neighbours_of_i:
                arc = model.NewBoolVar(f"fallback-parent:{cluster_index}:{i}:{j}")
                incoming[j].append(arc)
                model.Add(arc <= occupied[i]).OnlyEnforceIf(active)
                model.Add(ranks[j] >= ranks[i] + 1).OnlyEnforceIf([active, arc])
        model.Add(sum(roots.values()) == 1).OnlyEnforceIf(active)
        for j in range(n):
            model.Add(sum(incoming[j]) + roots[j] == occupied[j]).OnlyEnforceIf(active)

    # Only the legacy oversized-party adjacency fallback requires a
    # connected drawn cluster. A user-approved split may use distinct free
    # blocks on different tables/floors and is never silently enabled.
    for gid in sorted(adjacent_split):
        roots = {j: model.NewBoolVar(f"lone-root:{gid}:{j}") for j in range(n)}
        ranks = {j: model.NewIntVar(0, n, f"lone-rank:{gid}:{j}") for j in range(n)}
        incoming = {j: [] for j in range(n)}
        for j in range(n):
            model.Add(roots[j] <= x[gid, j])
            model.Add(ranks[j] == 0).OnlyEnforceIf(roots[j])
        for i, adjacent in neighbours.items():
            for j in adjacent:
                arc = model.NewBoolVar(f"lone-parent:{gid}:{i}:{j}")
                incoming[j].append(arc)
                model.Add(arc <= x[gid, i])
                model.Add(ranks[j] >= ranks[i] + 1).OnlyEnforceIf(arc)
        model.Add(sum(roots.values()) == 1)
        for j in range(n):
            model.Add(sum(incoming[j]) + roots[j] == x[gid, j])

    # Human instructions are mandatory during this and every subsequent
    # re-solve. They are NEVER allowed to weaken existing hard constraints.
    # Assumptions let the infeasibility report name the manual instruction
    # and the specific conflicting infinite-weight rule.
    for direction in problem.manual_instructions:
        gid = direction.group_id
        guard = hard(f"instruction:{direction.id}")
        if direction.action == "pin_placement":
            # One operator-confirmed arrangement, including any explicit split
            # and displaced parties, persists as hard guest-table directions.
            for guest_id, table_id in direction.guest_tables.items():
                target = next(j for j, table in enumerate(tables) if table.id == table_id)
                model.Add(guest_at[guest_id, target] == 1).OnlyEnforceIf(guard)
            continue
        eligible = [
            j for j, table in enumerate(tables)
            if (table.id == direction.place_id if direction.place_type == "table"
                else table.zone_id == direction.place_id)
        ]
        if direction.action == "not_here":
            for j in eligible:
                model.Add(x[gid, j] == 0).OnlyEnforceIf(guard)
        elif direction.place_type == "table" and gid in split_groups:
            # At least one part reaches the requested table; the rest are
            # listed explicitly in the resulting split placement.
            model.Add(x[gid, eligible[0]] == 1).OnlyEnforceIf(guard)
        elif direction.place_type == "table":
            model.Add(x[gid, eligible[0]] == 1).OnlyEnforceIf(guard)
        else:
            # A floor/zone direction applies to ALL members, even if split.
            for member in groups[gid]:
                model.Add(sum(guest_at[member.id, j] for j in eligible) == 1).OnlyEnforceIf(guard)

    for member in problem.guests:
        table_id = problem.locked_guest_tables.get(member.id)
        if table_id is not None:
            j = next(j for j, table in enumerate(tables) if table.id == table_id)
            model.Add(guest_at[member.id, j] == 1)

    terms = []
    quality_stages = defaultdict(list)
    quality_metrics = None
    if any(r.shape == "split_quality" for r in problem.rules):
        quality_metrics = split_quality_expressions(
            model, split_groups, ids, tables, x, neighbours, explicit_split)
    for rule in problem.rules:
        p = rule.parameters
        if rule.shape == "capacity":
            continue  # Capacity is always enforced, even without an explicit rule record.
        if rule.shape == "pin":
            gid = lookup[p["target"]]
            target = next(j for j, table in enumerate(tables) if table.id == p["table"])
            if gid in split_groups:
                # A hard pin still binds the entire imported party, not only
                # the named member: no illegal partial pin is introduced.
                for j in range(n):
                    if j != target:
                        model.Add(x[gid, j] == 0).OnlyEnforceIf(hard(f"rule:{rule.id}"))
            else:
                model.Add(loc[gid] == target).OnlyEnforceIf(hard(f"rule:{rule.id}"))
        elif rule.shape == "zone_restriction":
            allowed = _allowed_zones(rule)
            for gid, members in groups.items():
                matches = sum(_matched(guest, rule) for guest in members)
                if not matches:
                    continue
                for j, table in enumerate(tables):
                    if table.zone_id in allowed:
                        if rule.mode == "soft" and gid not in split_groups:
                            terms.append(rule.weight * matches * x[gid, j])
                    elif rule.mode == "hard":
                        model.Add(x[gid, j] == 0).OnlyEnforceIf(hard(f"rule:{rule.id}"))
                if rule.mode == "soft" and gid in split_groups:
                    allowed_tables = [x[gid, j] for j, t in enumerate(tables) if t.zone_id in allowed]
                    in_zone = model.NewBoolVar(f"zone:{rule.id}:{gid}")
                    if allowed_tables:
                        model.AddMaxEquality(in_zone, allowed_tables)
                    else:
                        model.Add(in_zone == 0)
                    terms.append(rule.weight * matches * in_zone)
        elif rule.shape == "table_property_need":
            # The weight belongs to each affected GUEST. Table tags cannot
            # grant points by themselves, and families remain atomic.
            for gid, members in groups.items():
                count = sum(_matched(guest, rule) for guest in members)
                if not count:
                    continue
                for j, table in enumerate(tables):
                    if _legacy_property_matches(table, zones_by_id, rule):
                        if rule.mode == "soft":
                            if gid in split_groups:
                                terms.extend(rule.weight * guest_at[guest.id, j]
                                             for guest in members if _matched(guest, rule))
                            else:
                                terms.append(rule.weight * count * x[gid, j])
                    elif rule.mode == "hard":
                        model.Add(x[gid, j] == 0).OnlyEnforceIf(hard(f"rule:{rule.id}"))
        elif rule.shape == "pair":
            if rule.id in fallback_by_rule:
                if rule.mode == "soft":
                    terms.append(rule.weight * fallback_by_rule[rule.id][0])
                continue
            a, b = lookup[p["left"]], lookup[p["right"]]
            together = p["relation"] == "together"
            if a == b:
                if rule.mode == "hard" and not together:
                    model.Add(0 == 1).OnlyEnforceIf(hard(f"rule:{rule.id}"))
                elif rule.mode == "soft" and together:
                    terms.append(rule.weight)
            elif a in split_groups or b in split_groups:
                if together:
                    # These groups are excluded from lone-split eligibility,
                    # but retain a sound hard meaning if linked in future.
                    if rule.mode == "hard":
                        assumption = hard(f"rule:{rule.id}")
                        for j in range(n):
                            model.Add(x[a, j] == x[b, j]).OnlyEnforceIf(assumption)
                        model.Add(sum(x[a, j] for j in range(n)) == 1).OnlyEnforceIf(assumption)
                elif rule.mode == "hard":
                    assumption = hard(f"rule:{rule.id}")
                    for j in range(n):
                        model.Add(x[a, j] + x[b, j] <= 1).OnlyEnforceIf(assumption)
                else:
                    overlap = []
                    for j in range(n):
                        both = model.NewBoolVar(f"overlap:{rule.id}:{j}")
                        model.Add(both <= x[a, j])
                        model.Add(both <= x[b, j])
                        model.Add(both >= x[a, j] + x[b, j] - 1)
                        overlap.append(both)
                    apart = model.NewBoolVar(f"apart:{rule.id}")
                    model.Add(sum(overlap) == 0).OnlyEnforceIf(apart)
                    model.Add(sum(overlap) >= 1).OnlyEnforceIf(apart.Not())
                    terms.append(rule.weight * apart)
            elif rule.mode == "hard":
                relation = loc[a] == loc[b] if together else loc[a] != loc[b]
                model.Add(relation).OnlyEnforceIf(hard(f"rule:{rule.id}"))
            else:
                same = model.NewBoolVar(f"same:{rule.id}")
                model.Add(loc[a] == loc[b]).OnlyEnforceIf(same)
                model.Add(loc[a] != loc[b]).OnlyEnforceIf(same.Not())
                terms.append(rule.weight * (same if together else (1 - same)))
        elif rule.shape == "attribute_grouping":
            multi = _multitag_pair_rule(problem.guests, rule)
            if multi is not None:
                _add_multitag_pair_terms(model, multi, problem.guests, guest_at, n, terms,
                                          lambda: hard(f"rule:{rule.id}"))
                continue
            effect = p.get("effect", "reward")
            by_value = defaultdict(list)
            for guest in problem.guests:
                if effect == "penalty":
                    # Missing attributes do not make a guest an "other" value.
                    if p["attribute"] not in guest.attributes:
                        continue
                    value = str(guest.attributes[p["attribute"]])
                    # A value filter compares that value with the other known
                    # values, without charging pairs among the others.
                    category = value if "value" not in p else (
                        "selected" if value == str(p["value"]) else "other")
                    by_value[category].append(guest.id)
                else:
                    for value in _values(guest, rule):
                        by_value[value].append(guest.id)
            if effect == "penalty":
                if len(by_value) < 2:
                    continue
                if rule.mode == "hard":
                    assumption = hard(f"rule:{rule.id}")
                    for j in range(n):
                        categories_at_table = []
                        for category, member_ids in by_value.items():
                            present = model.NewBoolVar(f"attribute-present:{rule.id}:{category}:{j}")
                            model.AddMaxEquality(present, [guest_at[g, j] for g in member_ids])
                            categories_at_table.append(present)
                        model.Add(sum(categories_at_table) <= 1).OnlyEnforceIf(assumption)
                else:
                    # Count cross-value pairs using C(total, 2) minus
                    # sum(C(value_count, 2)); avoids O(guests^2 * tables)
                    # reified pair variables. The only weight is rule data.
                    all_members = [g for member_ids in by_value.values() for g in member_ids]
                    def pairs_at_table(member_ids, category, j):
                        limit = len(member_ids)
                        count = model.NewIntVar(0, limit, f"count:{rule.id}:{category}:{j}")
                        model.Add(count == sum(guest_at[g, j] for g in member_ids))
                        pairs = model.NewIntVar(0, limit * (limit - 1) // 2,
                                                f"pairs:{rule.id}:{category}:{j}")
                        model.AddElement(count, [k * (k - 1) // 2 for k in range(limit + 1)], pairs)
                        return pairs
                    for j in range(n):
                        terms.append(-rule.weight * pairs_at_table(all_members, "all", j))
                        for category, member_ids in by_value.items():
                            terms.append(rule.weight * pairs_at_table(member_ids, category, j))
            elif rule.mode == "hard":
                assumption = hard(f"rule:{rule.id}")
                for member_ids in by_value.values():
                    if len(member_ids) < 2:
                        continue
                    first = member_ids[0]
                    for other in member_ids[1:]:
                        for j in range(n):
                            model.Add(guest_at[first, j] == guest_at[other, j]).OnlyEnforceIf(assumption)
            else:
                for value, member_ids in by_value.items():
                    max_count = len(member_ids)
                    if max_count < 2:
                        continue
                    triangular = [k * (k - 1) // 2 for k in range(max_count + 1)]
                    for j in range(n):
                        count = model.NewIntVar(0, max_count, f"count:{rule.id}:{value}:{j}")
                        model.Add(count == sum(guest_at[guest_id, j] for guest_id in member_ids))
                        score = model.NewIntVar(0, triangular[-1], f"pairs:{rule.id}:{value}:{j}")
                        model.AddElement(count, triangular, score)
                        terms.append(rule.weight * score)
        elif rule.shape == "small_group_priority":
            priority_tables = [j for j, table in enumerate(tables) if table.small_group_priority]
            for gid, members in groups.items():
                if chairs_needed(members) > 2 or not priority_tables:
                    continue
                if gid in split_groups:
                    preferred = model.NewBoolVar(f"small-priority:{rule.id}:{gid}")
                    model.AddMaxEquality(preferred, [x[gid, j] for j in priority_tables])
                    terms.append(rule.weight * preferred)
                else:
                    terms.extend(rule.weight * x[gid, j] for j in priority_tables)
        elif rule.shape == "split_penalty":
            # An atomic party occupies exactly one table and costs nothing.
            # No constant penalty exists outside an operator's rule instance.
            for gid in split_groups:
                terms.append(-rule.weight * (sum(x[gid, j] for j in range(n)) - 1))
        elif rule.shape == "split_quality":
            add_split_quality(split_terms(p["terms"]), quality_metrics, terms, quality_stages)
        elif rule.shape == "split_mixing_penalty":
            for mixed in split_mixing_terms(model, split_groups, ids, n, x, rule.id):
                terms.append(-rule.weight * mixed)
        elif rule.shape == "zone_companionship":
            for lone in _zone_companionship_penalties(model, rule, ids, tables, x):
                terms.append(-rule.weight * lone)
        elif rule.shape == "global_pattern":
            if p.get("enabled", False):
                sign = -1 if p.get("effect", "penalty") == "penalty" else 1
                for j, table in enumerate(tables):
                    matched = add_pattern_match(
                        model, p, f"{rule.id}:{table.id}", table.capacity,
                        sum(x[gid, j] for gid in ids), seats[j])
                    terms.append(sign * rule.weight * matched)
        elif rule.shape == "fill_efficiency":
            for j, table in enumerate(tables):
                used = model.NewBoolVar(f"used:{rule.id}:{table.id}")
                model.Add(seats[j] >= 1).OnlyEnforceIf(used)
                model.Add(seats[j] == 0).OnlyEnforceIf(used.Not())
                # Negative lower bound avoids hiding a hard capacity constraint in this definition.
                holes = model.NewIntVar(-len(problem.guests), table.capacity, f"holes:{rule.id}:{table.id}")
                model.Add(holes == table.capacity * used - seats[j])
                terms.append(-rule.weight * holes)

    # Table metadata alone contributes no soft score. Only rule instances do.
    tier_selection, tier_unknown = _resolve_tiered_stages(
        model, problem, groups, lookup, tables, x, assumptions, split_groups)
    if tier_unknown:
        return Plan(
            session_id=problem.session_id, status="unknown",
            solve_seconds=perf_counter() - start, layout=problem.layout,
            manual_instructions=problem.manual_instructions,
            message=("Tier placement feasibility was not proved within the solver time limit. "
                     "No lower-priority tier was selected without proof."),
        )

    split_priority = any(r.shape == "split_penalty" for r in problem.rules)
    priority_bits = ([x[gid, j] for gid in split_groups for j in range(n)]
                     if split_priority else [])
    if (priority_bits or quality_stages) and all(
            r.mode == "soft" or (r.mode == "hard" and r.shape in ("zone_restriction", "table_property_need"))
            for r in problem.rules):
        add_capacity_hint(model, groups, tables, split_groups, admissible_by_group,
                          problem, x, guest_at)
    optimization = optimize_with_split_priority(
        model, terms, priority_bits, problem.config, ranked_terms=quality_stages)
    solver, status = optimization.solver, optimization.status
    priority_proven = optimization.priority_proven
    elapsed = perf_counter() - start
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        conflicts = []
        message = "Time limit reached without a feasible plan; infeasibility is unproven."
        if status == cp_model.INFEASIBLE:
            core = _conflicting_rules(model, assumptions, problem)
            if core is None:
                message = ("No seating plan satisfies all hard constraints. "
                           "The conflicting rules could not be isolated within the diagnostic time limit.")
            elif core:
                conflicts = core
                message = ("These hard rules cannot all be satisfied together with the "
                           "table capacities and party grouping.")
            else:
                if split_groups:
                    conflicts = [
                        "Party too large — not achievable: oversized group(s) "
                        + ", ".join(sorted(split_groups))
                        + " cannot be seated on a connected adjacent-table set "
                        "while respecting all hard rules and table capacities."
                    ]
                    message = "The adjacent-table hard-case placement is not achievable."
                else:
                    conflicts = [_party_packing_summary(groups, tables)]
                    message = "The table capacities and whole-party placement prevent a seating plan."
        return Plan(
            session_id=problem.session_id,
            status="infeasible" if status == cp_model.INFEASIBLE else "unknown",
            conflicting_constraints=conflicts,
            solve_seconds=perf_counter() - start,
            layout=problem.layout, manual_instructions=problem.manual_instructions,
            message=message,
        )

    guest_placed = {
        guest.id: next(j for j in range(n) if solver.Value(guest_at[guest.id, j]))
        for guest in problem.guests
    }
    group_tables = {
        gid: {guest_placed[guest.id] for guest in members}
        for gid, members in groups.items()
    }
    placed = {gid: min(group_tables[gid]) for gid in ids}
    usage = {j: sum(guest.requires_chair and guest_placed[guest.id] == j
                    for guest in problem.guests) for j in range(n)}
    reasons = defaultdict(list)
    table_reasons = defaultdict(list)
    breakdown = []
    compromises = []
    matched_tables = []
    for gid in ids:
        if gid in split_groups:
            for j in group_tables[gid]:
                table = tables[j]
                table_reasons[gid, j].append(Reason(
                    rule_id=f"capacity:{table.id}",
                    description=f"Within the hard {table.capacity}-chair capacity of table {table.id}."))
        else:
            table = tables[placed[gid]]
            reasons[gid].append(Reason(rule_id=f"capacity:{table.id}",
                                       description=f"Within the hard {table.capacity}-chair capacity of table {table.id}."))
    for rule in problem.rules:
        p = rule.parameters
        points = 0
        details = {}
        if rule.shape == "tiered_placement":
            gid = lookup[p["target"]]
            tier, outcome = tier_selection.get(rule.id, (None, None))
            if outcome:
                explanation = (f"Whole party placed within placement tier {tier}; "
                               "earlier tiers could not seat the whole party under hard rules."
                               if outcome == "whole" and tier != 1 else
                               "Whole party placed within placement tier 1."
                               if outcome == "whole" else
                               f"Existing authorized split used within tier {tier}."
                               if tier is not None else
                               "No single tier could contain the existing authorized split.")
                reasons[gid].append(Reason(rule_id=rule.id, description=explanation, points=0))
        elif rule.shape == "split_quality":
            details = fixed_split_quality(split_terms(p["terms"]), group_tables,
                                          {j: table.capacity for j, table in enumerate(tables)}, neighbours)
            points = sum(details.values())
        elif rule.shape == "split_mixing_penalty":
            for gid in split_groups:
                if len(group_tables[gid]) <= 1:
                    continue
                for j in group_tables[gid]:
                    others=[other for other in ids if other!=gid and j in group_tables[other]]
                    if not others:
                        continue
                    loss=rule.weight*len(others)
                    points-=loss
                    detail=(f"Split family {group_name(gid)} shares table {tables[j].id} "
                            f"with {counted(len(others),'other party','other parties')}.")
                    compromises.append(Compromise(rule_id=rule.id,
                        description=detail,lost_points=loss))
                    table_reasons[gid,j].append(Reason(rule_id=rule.id,
                        description=detail,points=-loss))
        elif rule.shape == "zone_companionship":
            zone_groups = defaultdict(set)
            for gid, occupied_tables in group_tables.items():
                for index in occupied_tables:
                    zone_groups[tables[index].zone_id].add(gid)
            occupied_zones = [zone for zone, occupants in zone_groups.items() if occupants]
            excluded = set(p.get("exclude_groups", []))
            if len(occupied_zones) > 1:
                for zone in occupied_zones:
                    occupants = zone_groups[zone]
                    if len(occupants) != 1:
                        continue
                    gid = next(iter(occupants))
                    if gid in excluded:
                        continue
                    points -= rule.weight
                    detail = (f"Group {group_name(gid)} sits alone in zone {zone} "
                              "while another zone is occupied.")
                    compromises.append(Compromise(
                        rule_id=rule.id, description=detail, lost_points=rule.weight))
                    penalty = Reason(rule_id=rule.id, description=detail,
                                     points=-rule.weight)
                    if gid in split_groups:
                        # Assign the whole zone's penalty to exactly one of the
                        # group's table portions on that zone (not each portion).
                        first = min(index for index in group_tables[gid]
                                    if tables[index].zone_id == zone)
                        table_reasons[gid, first].append(penalty)
                    else:
                        reasons[gid].append(penalty)
        elif rule.shape == "small_group_priority":
            priority_tables = {j for j, table in enumerate(tables) if table.small_group_priority}
            for gid, members in groups.items():
                if chairs_needed(members) > 2 or not priority_tables:
                    continue
                matched = sorted(group_tables[gid] & priority_tables)
                if matched:
                    points += rule.weight
                    for j in matched:
                        reason = Reason(
                            rule_id=rule.id,
                            description=(f"Small group ({counted(len(members), 'person', 'people')}) "
                                         f"received priority at table {tables[j].id}."),
                            points=rule.weight / len(matched))
                        if gid in split_groups:
                            table_reasons[gid, j].append(reason)
                        else:
                            reasons[gid].append(reason)
                else:
                    names = ", ".join(sorted(tables[j].id for j in group_tables[gid]))
                    compromises.append(Compromise(
                        rule_id=rule.id,
                        description=f"Small group {group_name(gid)} is at {names}, not a designated small-group table.",
                        lost_points=rule.weight))
        elif rule.shape == "split_penalty":
            for gid in split_groups:
                extra_tables = len(group_tables[gid]) - 1
                if extra_tables <= 0:
                    continue
                penalty = rule.weight * extra_tables
                points -= penalty
                names = ", ".join(sorted(tables[j].id for j in group_tables[gid]))
                description = (f"Family {group_name(gid)} occupies {extra_tables + 1} tables "
                               f"({names}); {extra_tables} additional table(s), "
                               f"{penalty} penalty points.")
                compromises.append(Compromise(
                    rule_id=rule.id, description=description, lost_points=penalty))
                for j in group_tables[gid]:
                    table_reasons[gid, j].append(Reason(
                        rule_id=rule.id, description=description,
                        points=-penalty / len(group_tables[gid])))
        elif rule.shape == "small_group_priority":
            priority_tables = {j for j, table in enumerate(tables) if table.small_group_priority}
            for gid, members in groups.items():
                if chairs_needed(members) > 2 or not priority_tables:
                    continue
                matched = sorted(group_tables[gid] & priority_tables)
                if matched:
                    points += rule.weight
                    for j in matched:
                        reason = Reason(
                            rule_id=rule.id,
                            description=(f"Small group ({counted(len(members), 'person', 'people')}) "
                                         f"received priority at table {tables[j].id}."),
                            points=rule.weight / len(matched))
                        if gid in split_groups:
                            table_reasons[gid, j].append(reason)
                        else:
                            reasons[gid].append(reason)
                else:
                    names = ", ".join(sorted(tables[j].id for j in group_tables[gid]))
                    compromises.append(Compromise(
                        rule_id=rule.id,
                        description=f"Small group {group_name(gid)} is at {names}, not a designated small-group table.",
                        lost_points=rule.weight))
        elif rule.shape == "split_penalty":
            for gid in split_groups:
                extra_tables = len(group_tables[gid]) - 1
                if extra_tables <= 0:
                    continue
                penalty = rule.weight * extra_tables
                points -= penalty
                names = ", ".join(sorted(tables[j].id for j in group_tables[gid]))
                description = (f"Family {group_name(gid)} occupies {extra_tables + 1} tables "
                               f"({names}); {extra_tables} additional table(s), "
                               f"{penalty} penalty points.")
                compromises.append(Compromise(
                    rule_id=rule.id, description=description, lost_points=penalty))
                for j in group_tables[gid]:
                    table_reasons[gid, j].append(Reason(
                        rule_id=rule.id, description=description,
                        points=-penalty / len(group_tables[gid])))
        elif rule.shape == "attribute_grouping":
            multi = _multitag_pair_rule(problem.guests, rule)
            if multi is not None:
                points = _report_multitag_pairs(multi, problem.guests, guest_placed, tables,
                                                reasons, table_reasons, split_groups, compromises)
            else:
                if p.get("effect", "reward") == "penalty":
                    # Report the same cross-value pairs counted by the objective.
                    for j, table in enumerate(tables):
                        counts = defaultdict(int)
                        by_group = defaultdict(lambda: defaultdict(int))
                        for gid, members in groups.items():
                            for guest in members:
                                if guest_placed[guest.id] != j or p["attribute"] not in guest.attributes:
                                    continue
                                value = str(guest.attributes[p["attribute"]])
                                category = value if "value" not in p else (
                                    "selected" if value == str(p["value"]) else "other")
                                counts[category] += 1
                                by_group[gid][category] += 1
                        total = sum(counts.values())
                        cross_pairs = (total * (total - 1) -
                                       sum(q * (q - 1) for q in counts.values())) // 2
                        if rule.mode != "soft" or cross_pairs == 0:
                            continue
                        lost = rule.weight * cross_pairs
                        points -= lost
                        message = (f"{cross_pairs} cross-{p['attribute']} pair(s) at "
                                   f"table {table.id}; negative criterion penalty {lost}.")
                        compromises.append(Compromise(
                            rule_id=rule.id, description=message, lost_points=lost))
                        for gid, categories in by_group.items():
                            # Each cross pair has two members; charge half to each.
                            share = -rule.weight * sum(
                                q * (total - counts[value])
                                for value, q in categories.items()) / 2
                            reason = Reason(rule_id=rule.id, description=message, points=share)
                            if gid in split_groups:
                                table_reasons[gid, j].append(reason)
                            else:
                                reasons[gid].append(reason)
                else:
                    value_counts = defaultdict(lambda: defaultdict(int))
                    group_counts = defaultdict(lambda: defaultdict(int))
                    for gid, members in groups.items():
                        for guest in members:
                            for value in _values(guest, rule):
                                j = guest_placed[guest.id]
                                value_counts[value][j] += 1
                                group_counts[gid][value, j] += 1
                    for gid, vals in group_counts.items():
                        contributed = 0.0
                        for (val, j), k in vals.items():
                            q = value_counts[val][j]
                            if rule.mode == "soft":
                                contributed += rule.weight * (k * (k - 1) / 2 + k * (q - k) / 2)
                        if vals:
                            reasons[gid].append(Reason(rule_id=rule.id,
                                 description=f"Shares {p['attribute']} with guests at assigned tables.",
                                 points=contributed))
                    if rule.mode == "soft":
                        points = int(sum(rule.weight * sum(q * (q - 1) // 2 for q in per_table.values())
                                         for per_table in value_counts.values()))
                        all_values = {v: sum(per_table.values()) for v, per_table in value_counts.items()}
                        potential = sum(rule.weight * q * (q - 1) // 2 for q in all_values.values())
                        if potential > points:
                            compromises.append(Compromise(rule_id=rule.id,
                                description=(
                                    next((f"{p['attribute']}={val} is split across " +
                                          ", ".join(tables[j].id for j, q in per_table.items() if q)
                                          for val, per_table in value_counts.items()
                                          if sum(q > 0 for q in per_table.values()) > 1),
                                         "Matching attribute values are split across tables")
                                    + "; the separated guest pairs earn no grouping points."
                                ),
                                lost_points=potential - points))
        elif rule.shape == "zone_restriction":
            allowed = _allowed_zones(rule)
            total_matches = 0
            for gid, members in groups.items():
                k = sum(_matched(g, rule) for g in members)
                if not k:
                    continue
                total_matches += k
                group_zones = {tables[j].zone_id for j in group_tables[gid]}
                zone = next((z for z in sorted(group_zones) if z in allowed),
                            tables[placed[gid]].zone_id)
                if zone in allowed:
                    share = (rule.weight * k if rule.mode == "soft" else 0)
                    points += share
                    reasons[gid].append(Reason(rule_id=rule.id,
                        description=f"Group placed in permitted zone {zone} because a member has {p['attribute']}.",
                        points=share))
            if rule.mode == "soft" and total_matches * rule.weight > points:
                compromises.append(Compromise(rule_id=rule.id,
                    description=(
                        next((f"Group {group_name(gid)} sits in zone {tables[placed[gid]].zone_id} "
                              f"instead of a preferred zone {', '.join(sorted(allowed))}."
                              for gid, members in groups.items()
                              if any(_matched(g, rule) for g in members)
                              and tables[placed[gid]].zone_id not in allowed),
                             "Affected groups are outside their preferred zone.")
                    ),
                    lost_points=total_matches * rule.weight - points))
        elif rule.shape == "table_property_need":
            need = p["attribute"] + (("=" + str(p["value"])) if "value" in p else " (any value)")
            scope = p.get("property_scope", "table")
            match = p.get("property_match", "present")
            phrase = _legacy_property_phrase(rule)
            place_word = "floor" if scope == "floor" else "table"
            for gid, members in groups.items():
                count = sum(_matched(guest, rule) for guest in members)
                if not count:
                    continue
                if gid in split_groups:
                    matched = [guest for guest in members if _matched(guest, rule)]
                    successful = [g for g in matched if _legacy_property_matches(
                        tables[guest_placed[g.id]], zones_by_id, rule)]
                    earned = rule.weight * len(successful) if rule.mode == "soft" else 0
                    points += earned
                    requirements = (f"{place_word}s with property {p['property']}" if match == "present"
                                    else f"{place_word}s without property {p['property']}")
                    reasons[gid].append(Reason(
                        rule_id=rule.id,
                        description=(f"Guest need {need}: {len(successful)} of "
                                     f"{counted(count, 'affected guest')} at {requirements}."),
                        points=earned))
                    if rule.mode == "soft" and len(successful) < count:
                        lost = rule.weight * (count - len(successful))
                        compromises.append(Compromise(
                            rule_id=rule.id,
                            description=(f"Group {group_name(gid)} has "
                                         f"{counted(count - len(successful), 'guest')} outside {requirements}."),
                            lost_points=lost))
                    continue
                table = tables[placed[gid]]
                allowed = _legacy_property_matches(table, zones_by_id, rule)
                label = _legacy_place_label(table, zones_by_id, rule)
                earned = rule.weight * count if rule.mode == "soft" and allowed else 0
                points += earned
                if allowed:
                    reasons[gid].append(Reason(
                        rule_id=rule.id,
                        description=(f"Guest need {need} met: {label} {phrase} "
                                     f"({counted(count, 'affected guest')})."),
                        points=earned))
                elif rule.mode == "soft":
                    lost = rule.weight * count
                    problem_phrase = ("missing property " + p["property"] if match == "present"
                                      else "unwanted property " + p["property"] + " is present")
                    reasons[gid].append(Reason(
                        rule_id=rule.id,
                        description=(f"Guest need {need} not met at {label}: "
                                     f"{problem_phrase} ({lost} preference points unavailable)."),
                        points=0))
                    compromises.append(Compromise(
                        rule_id=rule.id,
                        description=(f"Group {group_name(gid)} needs {need} where the {place_word} "
                                     f"{phrase}, but sits at {label}."),
                        lost_points=lost))
        elif rule.shape == "pair":
            a, b = lookup[p["left"]], lookup[p["right"]]
            if rule.id in fallback_by_rule:
                active, party_size, members = fallback_by_rule[rule.id]
                if solver.Value(active):
                    points = rule.weight if rule.mode == "soft" else 0
                    tables_used = ", ".join(sorted({tables[placed[gid]].id for gid in members}))
                    for gid in {a, b}:
                        reasons[gid].append(Reason(rule_id=rule.id,
                            description=(f"Sit together: split across adjacent tables {tables_used} "
                                         f"because no single table fits the {party_size}-person linked party."),
                            points=points / len({a, b})))
                elif rule.mode == "soft":
                    for gid in {a, b}:
                        reasons[gid].append(Reason(rule_id=rule.id,
                            description=(f"Sit together not achievable: no single table fits the "
                                         f"{party_size}-person party and adjacent placement was not achieved.")))
                    compromises.append(Compromise(rule_id=rule.id,
                        description=(f"Sit together not achievable for the linked "
                                     f"{party_size}-person party: no adjacent-table placement."),
                        lost_points=rule.weight))
            else:
                together_achieved = len(group_tables[a] | group_tables[b]) == 1
                apart_achieved = a != b and not (group_tables[a] & group_tables[b])
                satisfied = together_achieved if p["relation"] == "together" else apart_achieved
                if satisfied:
                    points = rule.weight if rule.mode == "soft" else 0
                    for gid in {a, b}:
                        description = (f"Sit together achieved at the same table {tables[placed[a]].id}."
                                       if p["relation"] == "together"
                                       else f"Pair apart achieved at different tables.")
                        reasons[gid].append(Reason(rule_id=rule.id,
                            description=description, points=points / len({a, b})))
                elif rule.mode == "soft":
                    compromises.append(Compromise(rule_id=rule.id,
                        description=(f"Pair preference not met: {group_name(a)} at "
                                     f"{', '.join(sorted(tables[j].id for j in group_tables[a]))} "
                                     f"and {group_name(b)} at "
                                     f"{', '.join(sorted(tables[j].id for j in group_tables[b]))} "
                                     f"should be {p['relation']}. "
                                     + ("Hard pins involved: " + ", ".join(r.id for r in problem.rules
                                          if r.shape == "pin" and r.mode == "hard" and
                                          lookup[r.parameters["target"]] in {a, b})
                                        if any(r.shape == "pin" and r.mode == "hard" and
                                               lookup[r.parameters["target"]] in {a, b}
                                               for r in problem.rules) else "")),
                        lost_points=rule.weight))
        elif rule.shape == "pin":
            gid = lookup[p["target"]]
            reasons[gid].append(Reason(rule_id=rule.id,
                description=f"Hard pin keeps {group_name(gid)} at table {p['table']}."))
        elif rule.shape == "global_pattern":
            if p.get("enabled", False):
                sign = -1 if p.get("effect", "penalty") == "penalty" else 1
                description = pattern_description(p)
                for j, table in enumerate(tables):
                    at_table = [gid for gid in ids if j in group_tables[gid]]
                    facts = {"groups_at_table": len(at_table),
                             "occupied_seats": usage[j],
                             "empty_seats": table.capacity - usage[j]}
                    if not pattern_matches(p, facts):
                        continue
                    earned = sign * rule.weight
                    points += earned
                    message = (f"Global pattern [{description}] matched table {table.id} "
                               f"({counted(facts['groups_at_table'], 'group')}, "
                               f"{counted(facts['occupied_seats'], 'occupied seat')}, "
                               f"{counted(facts['empty_seats'], 'empty seat')}); "
                               f"{p.get('effect', 'penalty')} {counted(rule.weight, 'point')}.")
                    matched_tables.append(PatternMatch(
                        rule_id=rule.id, table_id=table.id, description=message, points=earned))
                    if earned < 0:
                        compromises.append(Compromise(rule_id=rule.id,
                            description=message, lost_points=rule.weight))
                    if at_table:
                        for gid in at_table:
                            reason = Reason(rule_id=rule.id,
                                description=message, points=earned / len(at_table))
                            if gid in split_groups:
                                table_reasons[gid, j].append(reason)
                            else:
                                reasons[gid].append(reason)
        elif rule.shape == "fill_efficiency":
            for j, table in enumerate(tables):
                holes = table.capacity - usage[j] if usage[j] else 0
                points -= rule.weight * holes
                if holes:
                    compromises.append(Compromise(rule_id=rule.id,
                        description=f"Table {table.id} has {counted(holes, 'empty chair')}.",
                        lost_points=rule.weight * holes))
                    for gid in ids:
                        if j in group_tables[gid]:
                            count = sum(g.requires_chair and guest_placed[g.id] == j
                                        for g in groups[gid])
                            share = -rule.weight * holes * count / usage[j]
                            reason = Reason(rule_id=rule.id,
                                description=f"Fill efficiency: {counted(holes, 'empty chair')} at table {table.id}.",
                                points=share)
                            if gid in split_groups:
                                table_reasons[gid, j].append(reason)
                            else:
                                reasons[gid].append(reason)
        if rule.mode == "soft":
            breakdown.append(ScoreItem(rule_id=rule.id, points=points, terms=details))
    assignments = []
    for gid, members in groups.items():
        if gid not in split_groups:
            assignments.append(Assignment(
                group_id=gid, group_name=group_names[gid], table_id=tables[placed[gid]].id,
                guest_ids=[guest.id for guest in members],
                guest_names=[guest.name for guest in members],
                guest_attributes=[guest.attributes for guest in members],
                reasons=reasons[gid],
                points=round(sum(r.points for r in reasons[gid]), 5)))
            continue
        table_names = ", ".join(sorted(tables[j].id for j in group_tables[gid]))
        explanation = Reason(
            rule_id=f"adjacent-fallback:{gid}" if gid in adjacent_split else f"manual-split:{gid}",
            description=(f"Group {group_name(gid)} split across adjacent tables {table_names} because "
                         f"no single table fits its {counted(len(members), 'guest')}."
                         if gid in adjacent_split else
                         f"Group {group_name(gid)} split by explicit permission across tables {table_names}."))
        for j in sorted(group_tables[gid]):
            subset = [g for g in members if guest_placed[g.id] == j]
            share = len(subset) / len(members)
            item_reasons = list(table_reasons[gid, j]) + [
                Reason(rule_id=r.rule_id, description=r.description, points=r.points * share)
                for r in reasons[gid]
            ] + [explanation]
            assignments.append(Assignment(
                group_id=gid, group_name=group_names[gid], table_id=tables[j].id,
                guest_ids=[g.id for g in subset],
                guest_names=[g.name for g in subset],
                guest_attributes=[g.attributes for g in subset],
                reasons=item_reasons, points=round(sum(r.points for r in item_reasons), 5)))

    table_usage = [
        TableUsage(table_id=t.id, name=t.name, zone_id=t.zone_id, capacity=t.capacity,
                   occupied=usage[j], empty_seats=t.capacity - usage[j])
        for j, t in enumerate(tables)
    ]
    calculated = sum(item.points for item in breakdown)
    if calculated != optimization.objective_points:
        raise RuntimeError(f"Score breakdown mismatch: {calculated} vs {optimization.objective_points}")
    return Plan(session_id=problem.session_id,
                status=("optimal" if status == cp_model.OPTIMAL and priority_proven else "feasible"),
                total_score=calculated, assignments=assignments,
                tables=table_usage, score_breakdown=breakdown, pattern_matches=matched_tables,
                compromises=compromises, solve_seconds=elapsed,
                layout=problem.layout, manual_instructions=problem.manual_instructions,
                message=("All hard constraints satisfied. Split quality priorities optimized."
                         if quality_stages and priority_proven else
                         "All hard constraints satisfied; split quality priorities are unproven."
                         if quality_stages else
                         "All hard constraints satisfied. Split-table count is globally minimal "
                         "under the active split rule." if split_priority and priority_proven else
                         "All hard constraints satisfied; split priority is unproven within this time limit."
                         if split_priority else "All hard constraints satisfied.") +
                         (" Earlier feasible placement retained; ordinary-score optimum unproved."
                          if optimization.retained_first else ""))


def _priority_marks(problem: Problem, groups: dict, lookup: dict) -> list[PriorityMark]:
    """Derive grade data from the operator's current marker rule instances.

    Larger grade means later seating. Where rules overlap, the most-low grade
    wins; source IDs are retained so the UI can explain the derived mark.
    No rule instance means no marking and no phase change.
    """
    graded: dict[str, tuple[int, set[str]]] = {}
    for rule in problem.rules:
        if rule.shape != "low_priority":
            continue
        p = rule.parameters
        if p["selector"] == "group":
            if p["group_id"] not in lookup:
                raise ValueError(f"Rule {rule.id}: unknown low-priority family {p['group_id']}")
            matched = [lookup[p["group_id"]]]
        else:
            matched = [gid for gid, members in groups.items()
                       if len(members) < p["threshold"]]
        for gid in matched:
            previous_grade, sources = graded.get(gid, (0, set()))
            graded[gid] = (max(previous_grade, p["grade"]), sources | {rule.id})
    result = []
    for gid, (grade, source_ids) in graded.items():
        members = groups[gid]
        names = [guest.name for guest in members]
        registered = distinct_party_name(
            gid, [guest.group_name for guest in members], names)
        if not registered and len(members) == 1:
            registered = names[0].strip()
        result.append(PriorityMark(
            group_id=gid, group_name=party_name_for(gid, registered, names),
            grade=grade, guest_count=len(members),
            source_rule_ids=sorted(source_ids)))
    return sorted(result, key=lambda mark: (mark.grade, mark.group_name, mark.group_id))


def _active_problem(problem: Problem, active_ids: set[str], lookup: dict) -> Problem:
    """Use the same validated rules, but never evaluate targets not in a stage."""
    def usable(rule):
        p = rule.parameters
        if rule.shape == "pair":
            return lookup[p["left"]] in active_ids and lookup[p["right"]] in active_ids
        if rule.shape in {"pin", "tiered_placement"}:
            return lookup[p["target"]] in active_ids
        return rule.shape != "low_priority"

    # An absent party cannot be exempted from a stage where it has no seats.
    # Keep the original operator setting on the full Problem unchanged.
    def stage_rule(rule):
        if rule.shape != "zone_companionship":
            return rule
        return rule.model_copy(update={"parameters": {
            **rule.parameters,
            "exclude_groups": [gid for gid in rule.parameters.get("exclude_groups", [])
                               if gid in active_ids],
        }})

    active_guests = [g for g in problem.guests if _group_id(g) in active_ids]
    guest_ids = {g.id for g in active_guests}
    directions = []
    for direction in problem.manual_instructions:
        if direction.group_id not in active_ids or direction.action == "unseat":
            continue
        if direction.action == "pin_placement":
            pins = {g: t for g, t in direction.guest_tables.items() if g in guest_ids}
            if not pins:
                continue
            directions.append(direction.model_copy(update={"guest_tables": pins}))
        else:
            directions.append(direction)
    return problem.model_copy(update={
        "guests": active_guests,
        "rules": [stage_rule(r) for r in problem.rules if usable(r)],
        "manual_instructions": directions,
        "splittable_groups": [gid for gid in problem.splittable_groups if gid in active_ids],
        "locked_guest_tables": {g: t for g, t in problem.locked_guest_tables.items()
                                if g in guest_ids},
    })


def _empty_stage(problem: Problem) -> Plan:
    """A legitimate stage when every family has been deferred."""
    return Plan(
        session_id=problem.session_id, status="optimal", total_score=0,
        tables=[TableUsage(table_id=t.id, name=t.name, zone_id=t.zone_id, capacity=t.capacity,
                           occupied=0, empty_seats=t.capacity)
                for t in problem.tables],
        manual_instructions=[], layout=problem.layout,
        message="No ordinary families in the first phase.")


def solve(problem: Problem) -> Plan:
    """Seat ordinary families first; defer graded marks and never auto-unseat.

    A stopped stage returns a reviewable *partial* plan with explicit pending
    parties, not a false successful plan or an automatically selected overflow.
    The operator alone can persist an 'unseat' or confirmed placement action.
    """
    start = perf_counter()
    # Match main: disabled instances are absent before priority-stage resolution.
    if any(not rule.enabled for rule in problem.rules):
        problem = problem.model_copy(update={
            "rules": [rule for rule in problem.rules if rule.enabled]
        })
    groups, lookup = _prepare(problem)
    marks = _priority_marks(problem, groups, lookup)
    by_grade = {mark.group_id: mark for mark in marks}
    unseated_ids = {i.group_id for i in problem.manual_instructions if i.action == "unseat"}
    not_seated = [
        NotSeatedGroup(
            group_id=gid,
            group_name=(next((m.group_name for m in marks if m.group_id == gid), None)
                        or party_name_for(gid, distinct_party_name(
                            gid, [g.group_name for g in members],
                            [g.name for g in members]), [g.name for g in members])),
            guest_ids=[g.id for g in members], guest_names=[g.name for g in members],
            grade=by_grade[gid].grade if gid in by_grade else None)
        for gid, members in groups.items() if gid in unseated_ids
    ]
    active_ids = set(groups) - unseated_ids
    active_count = sum(chairs_needed(groups[gid]) for gid in active_ids)
    chairs = sum(table.capacity for table in problem.tables)
    if active_count > chairs:
        short = active_count - chairs
        return Plan(
            session_id=problem.session_id, status="infeasible",
            message=f"Too many people — short by {short}. The operator must select whom to leave unseated.",
            conflicting_constraints=[
                f"Too many people — short by {short}: {active_count} guests, {chairs} chairs."
            ],
            priority_marks=marks, not_seated=not_seated,
            manual_instructions=problem.manual_instructions,
            layout=problem.layout, solve_seconds=perf_counter() - start)

    def result_with_metadata(plan, pending=None):
        plan.manual_instructions = problem.manual_instructions
        plan.priority_marks = marks
        plan.pending_groups = pending or []
        plan.not_seated = not_seated
        plan.solve_seconds = perf_counter() - start
        return validate_plan_lifecycle(plan)

    if not active_ids:
        return result_with_metadata(_empty_stage(problem))

    filtered = _active_problem(problem, active_ids, lookup)
    active_marks = [mark for mark in marks if mark.group_id in active_ids]
    if not active_marks:
        # Exact original, unphased engine behavior with no active marks.
        return result_with_metadata(_solve_core(filtered))

    # An accepted operator placement takes precedence over deferral:
    # its pin is mandatory already in the ordinary-family stage.
    approved = {
        i.group_id for i in problem.manual_instructions
        if i.action == "pin_placement"
    }
    deferred = {m.group_id for m in active_marks if m.group_id not in approved}
    included = active_ids - deferred
    if included:
        baseline = _solve_core(_active_problem(filtered, included, lookup))
        if baseline.status not in {"optimal", "feasible"}:
            return result_with_metadata(baseline)
    else:
        baseline = _empty_stage(problem)

    locked = {guest_id: a.table_id for a in baseline.assignments
              for guest_id in a.guest_ids}
    ordered_grades = sorted({by_grade[gid].grade for gid in deferred})
    for grade in ordered_grades:
        current = {gid for gid in deferred if by_grade[gid].grade == grade}
        candidate = _active_problem(filtered, included | current, lookup)
        candidate.locked_guest_tables = {
            **candidate.locked_guest_tables, **locked
        }
        stage = _solve_core(candidate)
        if stage.status not in {"optimal", "feasible"}:
            unresolved = [m for m in active_marks
                          if m.group_id in deferred - included]
            transition_plan_status(baseline, "needs_review")
            baseline.message = (
                f"Low-priority grade {grade} cannot be fitted into the remaining "
                "space without changing an earlier placement. Choose a solver-checked "
                "move, split or an explicit unseated decision."
                if stage.status == "infeasible" else
                f"Low-priority grade {grade} could not be confirmed before the time limit. "
                "Review options or increase the time limit."
            )
            baseline.conflicting_constraints = stage.conflicting_constraints
            return result_with_metadata(baseline, unresolved)
        baseline = stage
        included |= current
        locked = {guest_id: a.table_id for a in baseline.assignments
                  for guest_id in a.guest_ids}
    return result_with_metadata(baseline)
