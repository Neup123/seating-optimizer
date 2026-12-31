"""Annotate solved placements for display without changing optimization."""
from __future__ import annotations

from collections.abc import Sequence

from .display import floor_name
from .generic_evaluator import FixedContext
from .generic_rules import (Criterion, GenericRule, criterion_pairs_for_rule,
                            family_field_spec, matches_party)
from .models import Plan, Problem, Reason, Zone


def add_floor_names(plan: Plan, zones: Sequence[Zone]) -> None:
    plan.zone_names = {zone.id: zone.name.strip() for zone in zones if zone.name.strip()}


def _criterion_phrase(criterion: Criterion) -> str:
    """Describe the configured selector, never print the matched guest's data."""
    field = criterion.field.replace("_", " ").replace("-", " ").capitalize()
    aggregate = family_field_spec(criterion.field) if criterion.subject == "family" else None
    if aggregate and aggregate[1]:
        scope = {"min": "Lowest family", "max": "Highest family", "any": "Any family member's"}
        field = f"{scope[aggregate[0]]} {aggregate[1].replace('_', ' ')}"
    if criterion.value is None:
        return f"{field} has a recorded value"
    operator = {"==": "is", "!=": "is not", "<": "is less than", "<=": "is at most",
                ">": "is greater than", ">=": "is at least", "in": "is one of"}[criterion.op]
    values = criterion.value if criterion.op == "in" else [criterion.value]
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
    context = FixedContext(seated_guests, problem.tables, placement)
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
                elif all(context.has_property(table, rule.property) for table in tables):
                    for table in tables:
                        append((group, table.id), rule, "Table requirement",
                               f"Matches “{phrase}”; the table provides the required attribute "
                               f"“{rule.property}”.")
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
