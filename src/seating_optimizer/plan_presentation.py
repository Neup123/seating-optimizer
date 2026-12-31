"""Annotate solved placements for display without changing optimization."""
from __future__ import annotations

from collections.abc import Sequence

from .display import floor_name
from .generic_evaluator import FixedContext
from .generic_rules import (Criterion, GenericRule, criterion_pairs_for_rule,
                            family_field_spec, match_table_pattern, matches_party)
from .models import PatternMatch, Plan, Problem, Reason, Zone


def add_floor_names(plan: Plan, zones: Sequence[Zone]) -> None:
    plan.zone_names = {zone.id: zone.name.strip() for zone in zones if zone.name.strip()}


def add_venue_metadata(plan: Plan, problem: Problem) -> None:
    """Snapshot canonical venue facts for display; never alter solver inputs.

    Complete configurations already require matching mirrors. Bare solve
    requests also support legacy drawings that omit metadata. Always project
    the canonical Zone/Table facts, even without geometry, and synchronize a
    private copy of the output drawings without changing positions or input.
    """
    add_floor_names(plan, problem.zones)
    plan.zone_properties = {zone.id: list(zone.properties) for zone in problem.zones}
    tables = {table.id: table for table in problem.tables}
    for usage in plan.tables:
        table = tables.get(usage.table_id)
        if table is not None:
            usage.properties = list(table.properties)
    if plan.layout is not None:
        layout = plan.layout.model_copy(deep=True)
        for floor in layout.floors:
            if floor.zone_id in plan.zone_properties:
                floor.properties = list(plan.zone_properties[floor.zone_id])
            for drawing in floor.tables:
                table = tables.get(drawing.table_id)
                if table is not None:
                    drawing.properties = list(table.properties)
        plan.layout = layout


def add_table_pattern_matches(
    plan: Plan, problem: Problem, rules: Sequence[GenericRule],
) -> list[str]:
    """Project exact v2 table-pattern effects from the confirmed placement.

    This is not a new objective or a general allocation of rule points. Reuse
    the very same fixed-plan table matcher used for canonical scoring, and
    expose a rule's table-level records only if their signed sum equals its
    independently returned solver score. Failed parity is explicit, never a
    fabricated table contribution. Existing solver-produced matches win.
    """
    if plan.pattern_matches or plan.status not in ("optimal", "feasible", "needs_review"):
        return []
    active = [rule for rule in rules if rule.enabled and rule.mode == "soft"
              and (rule.engine, rule.mechanism) == ("inter", "table_pattern")]
    if not active:
        return []
    assigned = [(guest_id, entry.table_id) for entry in plan.assignments
                for guest_id in entry.guest_ids]
    placement = dict(assigned)
    tables = {table.id: table for table in problem.tables}
    usage = {table.table_id: table for table in plan.tables}
    guests = [guest for guest in problem.guests if guest.id in placement]
    # Confirm the complete table membership and chair facts of the actual
    # solver result before reusing them as presentation evidence.
    if (len(placement) != len(assigned) or set(placement) != {guest.id for guest in guests}
            or set(placement.values()) - set(tables) or set(usage) != set(tables)
            or len(usage) != len(plan.tables)):
        return ["Table pattern details were not shown because the recorded placement did not reconcile."]
    occupied = dict.fromkeys(tables, 0)
    for guest in guests:
        occupied[placement[guest.id]] += int(guest.requires_chair)
    if any(usage[table_id].capacity != table.capacity or usage[table_id].zone_id != table.zone_id
           or usage[table_id].occupied != occupied[table_id]
           or usage[table_id].empty_seats != table.capacity - occupied[table_id]
           for table_id, table in tables.items()):
        return ["Table pattern details were not shown because the recorded table counts did not reconcile."]

    warnings = []
    for rule in active:
        scores = [item.points for item in plan.score_breakdown if item.rule_id == rule.id]
        if len(scores) != 1 or rule.weight is None or rule.polarity not in ("reward", "penalty"):
            warnings.append("A table pattern lacked a unique recorded score; its table details were not shown.")
            continue
        points = rule.weight if rule.polarity == "reward" else -rule.weight
        matches = [
            PatternMatch(rule_id=rule.id, table_id=table.id, points=points,
                         description=f"All configured table conditions matched at {table.name or ('table ' + table.id)}.")
            for table in problem.tables
            if match_table_pattern(rule.conditions, table_id=table.id, tables=problem.tables,
                                   guests=guests, guest_tables=placement)
        ]
        if sum(match.points for match in matches) != scores[0]:
            warnings.append(f"Table pattern details for {rule.name.strip() or 'an unnamed condition'} were not shown because their signed sum did not match the recorded score.")
            continue
        plan.pattern_matches.extend(matches)
    return warnings


def _criterion_phrase(criterion: Criterion) -> str:
    """Describe the configured selector, never print the matched guest's data."""
    field = criterion.field.replace("_", " ").replace("-", " ").capitalize()
    aggregate = family_field_spec(criterion.field) if criterion.subject == "family" else None
    if aggregate and aggregate[1]:
        scope = {"min": "Lowest family", "max": "Highest family",
                 "any": "Any family member's", "any_tag": "Family member values for"}
        field = f"{scope[aggregate[0]]} {aggregate[1].replace('_', ' ')}"
    tag_set = aggregate is not None and aggregate[0] == "any_tag"
    if criterion.value is None:
        return f"{field} are recorded" if tag_set else f"{field} has a recorded value"
    values = criterion.value if criterion.op == "in" else [criterion.value]
    guest_text_set = (criterion.subject == "guest" and criterion.field not in ("name", "party")
                      and criterion.op in ("==", "!=", "in")
                      and all(isinstance(value, str) for value in values))
    if tag_set:
        operator = {"==": "include", "!=": "do not include", "in": "include one of"}[criterion.op]
    elif guest_text_set:
        # Multi-valued attributes compare by complete token membership, not
        # whole-cell equality (nor substring). A scalar text value is one tag.
        operator = {"==": "includes", "!=": "does not include", "in": "includes one of"}[criterion.op]
    else:
        operator = {"==": "is", "!=": "is not", "<": "is less than", "<=": "is at most",
                    ">": "is greater than", ">=": "is at least", "in": "is one of"}[criterion.op]
    text = ", ".join(("Yes" if item else "No") if isinstance(item, bool)
                     else str(item) for item in values)
    return f"{field} {operator} {text}"


def add_hard_rule_reasons(
    plan: Plan, problem: Problem, rules: Sequence[GenericRule],
) -> None:
    """Describe confirmed rule membership, not why the optimizer chose a tie-break.

    Use the same typed selectors and pair test as the solver. Hard placement and
    table-property requirements apply to the entire matching party, including
    every portion when split. Only seated guests from the final run participate.
    No result, permission, or effect is changed by this projection.
    """
    supported = {
        ("venue", "locked_assignment"), ("venue", "placement_by_criterion"),
        ("venue", "property_need"), ("intra", "own_attribute_grouping"),
        ("inter", "criterion_pairs"),
    }
    active = [rule for rule in rules if rule.enabled and rule.mode == "hard"
              and (rule.engine, rule.mechanism) in supported]
    if not active or not plan.assignments:
        return
    assignment_by_guest = {
        guest_id: entry for entry in plan.assignments for guest_id in entry.guest_ids
    }
    placement = {guest_id: entry.table_id for guest_id, entry in assignment_by_guest.items()}
    seated_guests = [guest for guest in problem.guests if guest.id in placement]
    context = FixedContext(seated_guests, problem.tables, placement, zones=problem.zones)
    entries = {(entry.group_id, entry.table_id): entry for entry in plan.assignments}

    def append(key: tuple[str, str], rule: GenericRule, label: str, description: str) -> None:
        entry = entries[key]
        if all(reason.rule_id != rule.id for reason in entry.reasons):
            title = rule.name.strip() or label
            entry.reasons.append(Reason(rule_id=rule.id, description=f"{title}: {description}"))

    for rule in active:
        if rule.mechanism == "locked_assignment":
            try:
                group = context.target_group(rule.target)
            except ValueError:
                # The lock may target an unseated or still pending party.
                continue
            if context.group_tables[group] == {rule.table}:
                table = context.table_by_id[rule.table]
                append((group, table.id), rule, "Locked assignment",
                       f"This party is locked to {table.name or ('table ' + table.id)}.")
            continue

        criterion = Criterion.model_validate(rule.criterion)
        phrase = _criterion_phrase(criterion)
        if rule.mechanism in ("placement_by_criterion", "property_need"):
            for group, members in context.groups.items():
                if not matches_party(members, criterion):
                    continue
                tables = [context.table_by_id[table_id]
                          for table_id in sorted(context.group_tables[group])]
                if rule.mechanism == "placement_by_criterion":
                    if not all(table.zone_id in rule.zones for table in tables):
                        continue
                    for table in tables:
                        append((group, table.id), rule, "Floor requirement",
                               f"Matches “{phrase}”; allowed floor: {floor_name(plan, table.zone_id)}.")
                elif all(context.satisfies_property(table, rule) for table in tables):
                    for table in tables:
                        scope_label = "floor" if rule.property_scope == "floor" else "table"
                        target = (floor_name(plan, table.zone_id) if rule.property_scope == "floor"
                                  else table.name or table.id)
                        relation = ("does not have the excluded attribute"
                                    if rule.property_match == "absent"
                                    else "provides the required attribute")
                        append((group, table.id), rule, f"{scope_label.capitalize()} requirement",
                               f"Matches “{phrase}”; the {scope_label} {target} {relation} “{rule.property}”.")
            continue

        together = rule.polarity == "reward"
        affected = set()
        for first, second in criterion_pairs_for_rule(
                seated_guests, rule, within=rule.engine == "intra"):
            if (placement[first.id] == placement[second.id]) != together:
                continue
            for guest in (first, second):
                entry = assignment_by_guest[guest.id]
                affected.add((entry.group_id, entry.table_id))
        for key in sorted(affected):
            append(key, rule, "Guest grouping requirement",
                   f"Under the “{phrase}” condition, matching guests are seated together."
                   if together else
                   f"Under the “{phrase}” condition, guests who must sit apart are separated.")
