"""Rule data and shared scoring for family table portions."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter


class SplitQualityTerm(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    metric: Literal["extra_portions", "portion_capacity", "mixed_portions"]
    polarity: Literal["penalty", "reward"]
    weight: int = Field(ge=1, le=1_000_000)
    priority: int = Field(ge=1, le=3)


DEFAULT_SPLIT_TERMS = (
    SplitQualityTerm(metric="extra_portions", polarity="penalty", weight=1, priority=1),
    SplitQualityTerm(metric="portion_capacity", polarity="reward", weight=1, priority=2),
    SplitQualityTerm(metric="mixed_portions", polarity="penalty", weight=1, priority=3),
)
_TERM_LIST = TypeAdapter(list[SplitQualityTerm])


def split_terms(data):
    terms = _TERM_LIST.validate_python(data)
    if sorted(term.metric for term in terms) != sorted(term.metric for term in DEFAULT_SPLIT_TERMS):
        raise ValueError("Split quality requires one term each for portions, capacity and mixing")
    return terms


def signed_points(terms, metrics):
    """Apply identical coefficients to placement counts and CP-SAT expressions."""
    return {
        term.metric: (-1 if term.polarity == "penalty" else 1) * term.weight * metrics[term.metric]
        for term in terms
    }


def _connected(places, neighbours):
    visited = set()
    pending = [next(iter(places))]
    while pending:
        table = pending.pop()
        if table not in visited:
            visited.add(table)
            pending.extend((neighbours[table] & places) - visited)
    return visited == places


def fixed_split_quality(terms, group_tables, capacities, neighbours):
    occupants = {table: 0 for table in capacities}
    for places in group_tables.values():
        for table in places:
            occupants[table] += 1
    split = [places for places in group_tables.values() if len(places) > 1]
    return signed_points(terms, {
        "extra_portions": sum(len(places) - 1 for places in split),
        "portion_capacity": sum(
            capacities[table] for places in split if _connected(places, neighbours)
            for table in places
        ),
        "mixed_portions": sum(occupants[table] > 1 for places in split for table in places),
    })


def _connected_occupancy(model, occupied, neighbours, tag):
    """Count components with a rooted tree in each occupied component."""
    size = len(occupied)
    roots = [model.NewBoolVar(f"{tag}:{j}:root") for j in range(size)]
    ranks = [model.NewIntVar(0, size - 1, f"{tag}:{j}:rank") for j in range(size)]
    labels = [model.NewIntVar(0, size - 1, f"{tag}:{j}:component") for j in range(size)]
    for j in range(size):
        parents = []
        model.Add(labels[j] == j).OnlyEnforceIf(roots[j])
        for i in sorted(neighbours[j]):
            if i < j:
                model.Add(labels[i] == labels[j]).OnlyEnforceIf([occupied[i], occupied[j]])
            parent = model.NewBoolVar(f"{tag}:{j}:parent:{i}")
            model.AddImplication(parent, occupied[i])
            model.Add(ranks[j] > ranks[i]).OnlyEnforceIf(parent)
            parents.append(parent)
        model.Add(sum(parents) + roots[j] == occupied[j])
    # Adjacent occupied tables must have the same root label. Descending
    # ranks exclude cycles, so separate components cannot claim the same root.
    connected = model.NewBoolVar(f"{tag}:connected")
    model.Add(sum(roots) == 1).OnlyEnforceIf(connected)
    model.Add(sum(roots) != 1).OnlyEnforceIf(connected.Not())
    return connected


def split_quality_expressions(model, split_groups, groups, tables, occupancy,
                              neighbours, explicit):
    """Score only actual splits, without restricting a manually permitted split."""

    extras, capacities, mixed = [], [], []
    for group in sorted(split_groups):
        count = sum(occupancy[group, j] for j in range(len(tables)))
        extras.append(count - 1)
        is_split = model.NewBoolVar(f"quality:{group}:split")
        model.Add(count >= 2).OnlyEnforceIf(is_split)
        model.Add(count <= 1).OnlyEnforceIf(is_split.Not())
        connected = (_connected_occupancy(
            model, [occupancy[group, j] for j in range(len(tables))], neighbours, f"quality:{group}")
            if group in explicit else None)
        for j, table in enumerate(tables):
            portion = model.NewBoolVar(f"quality:{group}:{j}:portion")
            occupied = occupancy[group, j]
            model.AddMultiplicationEquality(portion, [occupied, is_split])
            adjacent_portion = portion
            if connected is not None:
                adjacent_portion = model.NewBoolVar(f"quality:{group}:{j}:adjacent")
                model.AddMultiplicationEquality(adjacent_portion, [portion, connected])
            capacities.append(table.capacity * adjacent_portion)
            shared = model.NewBoolVar(f"quality:{group}:{j}:mixed")
            others = sum(occupancy[other, j] for other in groups if other != group)
            model.AddImplication(shared, portion)
            model.Add(others >= 1).OnlyEnforceIf(shared)
            model.Add(others == 0).OnlyEnforceIf([portion, shared.Not()])
            mixed.append(shared)
    return {
        "extra_portions": sum(extras),
        "portion_capacity": sum(capacities),
        "mixed_portions": sum(mixed),
    }


def add_split_quality(terms, metrics, objective, stages):
    points = signed_points(terms, metrics)
    objective.extend(points.values())
    for term in terms:
        if not isinstance(points[term.metric], int):
            stages[term.priority].append(points[term.metric])
    return points
