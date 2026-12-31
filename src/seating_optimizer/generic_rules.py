"""Version-2 generic rule schema and criterion expressions.

This module intentionally has no dependency on the legacy Shape literal or UI.
The registry is the source of truth for mechanism discovery. A disabled record
keeps its original data without validating the mechanism's content.
"""
from __future__ import annotations

import builtins
import json
import math
import re
from dataclasses import dataclass
from collections import defaultdict
from itertools import combinations
from importlib.resources import files
from typing import Any, Literal, Mapping, Sequence

from pydantic import BaseModel, ConfigDict, Field, model_validator


from .attributes import attribute_values
from .rule_metadata import RuleColor, RuleIcon
from .split_quality import DEFAULT_SPLIT_TERMS, split_terms


ENGINES = {
    "intra": {
        "split_term": ("soft",),
        "split_quality": ("soft",),
        "split_mixing_term": ("soft",),
        "own_attribute_grouping": ("soft", "hard"),
    },
    "inter": {
        "pair_relation": ("hard", "soft"),
        "criterion_pairs": ("hard", "soft"),
        "table_pattern": ("soft",),
        "companionship": ("soft",),
    },
    "venue": {
        "placement_by_criterion": ("hard", "soft"),
        "tiered_placement": ("staged",),
        "property_need": ("hard", "soft"),
        "holes_term": ("soft",),
        "property_fit": ("soft",),
        "locked_assignment": ("hard",),
    },
    # Stage is an ordering layer, not a fourth scoring relation.
    "stage": {"priority_mark": ("mark",)},
}
OPERATORS = ("==", "!=", "<", "<=", ">", ">=", "in")
# Only one outer aggregate is interpreted; its argument is a literal imported
# key, not another expression. Permit spaces, punctuation and parenthetical
# text in source headers, but never line breaks or NULs.
_FAMILY_AGGREGATE = re.compile(r"^(min|max|any|any_tag)\(([^\r\n\x00]+)\)$")
PROPERTY_SCOPES = ("table", "floor")
PROPERTY_MATCHES = ("present", "absent")
_FAMILY_ALIASES = {
    "youngest_age(family)": ("min", "age"),
    "oldest_age(family)": ("max", "age"),
}


def family_field_spec(field: str) -> tuple[str, str | None] | None:
    """Parse an explicitly named family aggregate, without executing input."""
    if field == "party_size":
        return "size", None
    if field in _FAMILY_ALIASES:
        return _FAMILY_ALIASES[field]
    match = _FAMILY_AGGREGATE.fullmatch(field)
    return (match.group(1), match.group(2)) if match and match.group(2).strip() else None


def family_value(members: Sequence[Any], field: str) -> int | float | list[Any] | None:
    """Aggregate numeric guest attributes or known member tokens; no missing-to-zero cast."""
    spec = family_field_spec(field)
    if spec is None:
        return None
    aggregate, member_field = spec
    if aggregate == "size":
        return len(members)
    if aggregate == "any_tag":
        tokens = [value for member in members for value in guest_tokens(member, member_field)]
        return tokens or None
    values = [guest_value(member, member_field) for member in members]
    numbers = [float(value) for value in values if _number(value)]
    if not numbers:
        return None
    if aggregate == "min":
        return min(numbers)
    if aggregate == "max":
        return max(numbers)
    return numbers  # any(field): existential comparison over family members

SCORING_POLARITY = {
    ("intra", "split_term"): "penalty",
    ("intra", "split_mixing_term"): "penalty",
    ("inter", "companionship"): "penalty",
    ("venue", "holes_term"): "penalty",
    ("venue", "property_fit"): "reward",
    ("venue", "placement_by_criterion"): "reward",
    ("venue", "property_need"): "penalty",
}


class Criterion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    subject: Literal["guest", "family", "pair", "table"] = "guest"
    field: str = Field(min_length=1)
    op: Literal["==", "!=", "<", "<=", ">", ">=", "in"] = "=="
    value: Any = None
    scope: Literal["within", "across"] | None = None

    @model_validator(mode="after")
    def check(self) -> "Criterion":
        if family_field_spec(self.field) is not None and self.field != "party_size":
            self.subject = "family"
        if self.op == "in":
            if not isinstance(self.value, list) or not self.value:
                raise ValueError("'in' requires a nonempty value list")
            kinds = {"bool" if isinstance(v, bool) else "text" if isinstance(v, str)
                     else "number" if _number(v) else "invalid"
                     for v in self.value}
            if len(kinds) != 1 or "invalid" in kinds:
                raise ValueError("'in' requires homogeneous scalar values")
        elif isinstance(self.value, (list, dict)):
            raise ValueError("Comparison value must be a scalar")
        elif self.value is None and self.op != "==":
            raise ValueError("Missing values are permitted only for unfiltered grouping")
        if self.op in ("<", "<=", ">", ">=") and (
            isinstance(self.value, bool) or not _number(self.value)
        ):
            raise ValueError("Ordered comparisons require a numeric value")
        if self.scope is not None and self.subject != "guest":
            raise ValueError("Pair scope applies only to guest criteria")
        if self.subject == "guest" and self.field in ("name", "party"):
            # These built-ins are identities, not imported tag collections or
            # numeric attributes. In particular party "001" is not "1".
            if self.op not in ("==", "!=", "in"):
                raise ValueError("Guest names and party IDs require literal comparisons")
            if self.value is not None and (self.op == "in" and
                any(not isinstance(v, str) for v in self.value) or self.op != "in" and
                not isinstance(self.value, str)):
                raise ValueError("Guest names and party IDs require text values")
        if self.subject == "family" and family_field_spec(self.field) is None:
            raise ValueError(f"Unknown family aggregate {self.field!r}")
        if self.subject == "family":
            aggregate = family_field_spec(self.field)[0]
            if aggregate == "any_tag":
                if self.op not in ("==", "!=", "in"):
                    raise ValueError("Family tag selectors require equality, inequality or membership")
            else:
                if aggregate == "any" and self.value is None:
                    raise ValueError("any(field) requires a comparison value")
                if self.value is not None and (self.op == "in" and
                    any(not _number(v) for v in self.value) or self.op != "in" and
                    not _number(self.value)):
                    raise ValueError("Family numeric aggregates require numeric comparison values")
        return self


def _number(value: Any) -> bool:
    try:
        return not isinstance(value, bool) and math.isfinite(float(value))
    except (TypeError, ValueError, OverflowError):
        return False


def _coerce(actual: Any, expected: Any) -> tuple[Any, Any]:
    """Compare imported string columns with typed expressions predictably."""
    if isinstance(expected, bool):
        if isinstance(actual, bool):
            return actual, expected
        if isinstance(actual, str) and actual.strip().casefold() in ("true", "false"):
            return actual.strip().casefold() == "true", expected
        return actual, expected
    if _number(expected):
        return (float(actual), float(expected)) if _number(actual) else (actual, expected)
    return str(actual), str(expected)


def compare_value(actual: Any, op: str, expected: Any) -> bool:
    """Missing data is handled by the caller; no Python eval or silent casts."""
    if op == "in":
        return any(compare_value(actual, "==", item) for item in expected)
    a, b = _coerce(actual, expected)
    if op in ("<", "<=", ">", ">="):
        if not _number(actual) or not _number(expected):
            return False
        # Imported CSV numeric fields are strings; ordered comparison must
        # be numeric, never lexicographic (e.g. 100 < 65 is false).
        a, b = float(actual), float(expected)
    if op == "==":
        return type(a) is type(b) and a == b
    if op == "!=":
        return type(a) is not type(b) or a != b
    return {
        "<": lambda: a < b,
        "<=": lambda: a <= b,
        ">": lambda: a > b,
        ">=": lambda: a >= b,
    }[op]()


def guest_value(guest: Any, field: str) -> Any:
    if field == "name":
        return guest.name
    if field == "party":
        return guest.group_id or "guest:" + guest.id
    return guest.attributes.get(field)


def guest_tokens(guest: Any, field: str) -> tuple[Any, ...]:
    """Only free-form attributes are token lists. Names and group IDs are literal."""
    value = guest_value(guest, field)
    if field in ("name", "party"):
        return (value,) if value is not None else ()
    return attribute_values(value)


def _token_equal(actual: Any, expected: Any) -> bool:
    # Preserve the typed numeric/boolean coercions of the existing criterion
    # language. Free-form text labels compare by exact case-insensitive token.
    if isinstance(actual, str) and isinstance(expected, str):
        return actual.casefold() == expected.strip().casefold()
    return compare_value(actual, "==", expected)


def compare_attribute_tokens(values: Sequence[Any], op: str, expected: Any) -> bool:
    """Select existing tokens, never substrings or implicitly missing fields.

    Inequality means the recorded value set contains NONE of the specified
    value. Ordered comparisons remain scalar numeric comparisons.
    """
    if not values:
        return False
    if expected is None:
        return op == "=="
    if op in ("<", "<=", ">", ">="):
        return len(values) == 1 and compare_value(values[0], op, expected)
    if op == "in":
        return any(_token_equal(value, item) for value in values for item in expected)
    matched = any(_token_equal(value, expected) for value in values)
    return matched if op == "==" else not matched


def _literal_match(actual: Any, op: str, expected: Any) -> bool:
    if actual is None:
        return False
    if expected is None:
        return op == "=="
    if op == "in":
        return any(isinstance(item, str) and actual == item for item in expected)
    same = isinstance(expected, str) and actual == expected
    return same if op == "==" else not same


def match_guest(guest: Any, criterion: Criterion | Mapping[str, Any]) -> bool:
    c = criterion if isinstance(criterion, Criterion) else Criterion.model_validate(criterion)
    if c.subject != "guest":
        raise ValueError("Guest matcher requires a guest criterion")
    actual = guest_value(guest, c.field)
    if c.field in ("name", "party"):
        return _literal_match(actual, c.op, c.value)
    return compare_attribute_tokens(guest_tokens(guest, c.field), c.op, c.value)


def match_family(members: Sequence[Any], criterion: Criterion | Mapping[str, Any]) -> bool:
    c = criterion if isinstance(criterion, Criterion) else Criterion.model_validate(criterion)
    if c.subject != "family":
        raise ValueError("Family matcher requires subject=family")
    value = family_value(members, c.field)
    if value is None:
        return False
    aggregate, member_field = family_field_spec(c.field)
    if aggregate == "any_tag":
        if member_field in ("name", "party"):
            if c.value is None:
                return bool(value)
            if c.op == "!=":
                return not any(_literal_match(item, "==", c.value) for item in value)
            return any(_literal_match(item, c.op, c.value) for item in value)
        return compare_attribute_tokens(value, c.op, c.value)
    if isinstance(value, list):
        return any(compare_value(item, c.op, c.value) for item in value)
    return c.value is None or compare_value(value, c.op, c.value)


def matches_party(members: Sequence[Any], criterion: Criterion) -> bool:
    """A family selector matches the aggregate; a guest selector matches any member."""
    return (match_family(members, criterion) if criterion.subject == "family"
            else any(match_guest(member, criterion) for member in members))


def placement_property_matches(
    table: Any, zones: Mapping[str, Any], property_name: str, *,
    scope: str = "table", match: str = "present", priority_marker: bool = True,
) -> bool:
    """One venue predicate shared by eligibility, constraints, score and reasons.

    Empty tags on a real floor are known absence; a missing floor definition
    is not. Legacy table property rules can retain tag-only semantics, whereas
    the existing v2 small-group-priority alias reads its structural table flag.
    """
    if scope not in PROPERTY_SCOPES or match not in PROPERTY_MATCHES:
        raise ValueError("Unknown placement property scope or match")
    if not isinstance(property_name, str) or not property_name.strip():
        raise ValueError("Placement attribute must be nonempty")
    expected = property_name.strip().casefold()
    if scope == "floor":
        if table.zone_id not in zones:
            raise ValueError("Floor attribute rules require the table's actual floor metadata")
        has_property = expected in {tag.casefold() for tag in zones[table.zone_id].properties}
    elif priority_marker and expected == "small_group_priority":
        # A long-standing v2 migration alias, not a new condition type.
        has_property = table.small_group_priority
    else:
        has_property = expected in {tag.casefold() for tag in table.properties}
    return has_property if match == "present" else not has_property


def rule_property_matches(table: Any, zones: Mapping[str, Any], rule: "GenericRule") -> bool:
    return placement_property_matches(table, zones, rule.property,
                                      scope=rule.property_scope, match=rule.property_match)


def pair_value_signature(guest: Any, criterion: Criterion) -> frozenset[tuple[str, Any]]:
    """Relevant category tokens for one guest pair (never a per-token score).

    A positive equality/in filter limits relevance to the selected tokens so
    two guests sharing an unrelated tag do not satisfy that rule. Unfiltered
    grouping uses every known token. Names/party identifiers are literal, and
    numeric/boolean data remain typed just like the original categories.
    """
    values = guest_tokens(guest, criterion.field)
    if criterion.field in ("name", "party"):
        return frozenset(("literal", value) for value in values if
                         criterion.value is None or criterion.op not in ("==", "in")
                         or _literal_match(value, criterion.op, criterion.value))
    if criterion.value is not None and criterion.op in ("==", "in"):
        expected = criterion.value if criterion.op == "in" else [criterion.value]
        values = tuple(value for value in values if any(_token_equal(value, item) for item in expected))
    return frozenset(("text", value.casefold()) if isinstance(value, str) else ("scalar", value)
                     for value in values)


def same_criterion_pair_count(members: Sequence[Any], criterion: Criterion, pair_count):
    """Count overlapping category pairs once using the caller's pair algebra.

    Existing single-value buckets stay disjoint. For multivalued columns,
    use an inverted token index to join intersecting *distinct signatures*,
    deduplicating each category pair even if it shares several tokens.
    CP-SAT callers retain their optimized count/choose variables; pure fixed
    plans can count the same exact unordered pair using the predicate below.
    """
    categories: dict[frozenset, list[Any]] = defaultdict(list)
    for guest in members:
        signature = pair_value_signature(guest, criterion)
        if signature:
            categories[signature].append(guest)
    signatures = list(categories)
    if not signatures:
        return 0
    common = set(signatures[0])
    for signature in signatures[1:]:
        common.intersection_update(signature)
        if not common:
            break
    if common:
        # Everyone with a relevant signature shares a token. Avoid the
        # quadratic signature graph for a common tag plus many extra labels.
        return pair_count([guest for members in categories.values() for guest in members])
    counts = [pair_count(categories[signature]) for signature in signatures]
    by_token: dict[tuple[str, Any], list[int]] = defaultdict(list)
    overlapping: set[tuple[int, int]] = set()
    for index, signature in enumerate(signatures):
        for token in signature:
            overlapping.update((prior, index) for prior in by_token[token])
            by_token[token].append(index)
    return sum(counts) + sum(
        pair_count(categories[signatures[a]] + categories[signatures[b]]) - counts[a] - counts[b]
        for a, b in sorted(overlapping)
    )


def criterion_pairs_for_rule(guests: Sequence[Any], rule: "GenericRule", *, within: bool):
    """Exactly one pair for a relevant shared-token reward or unlike penalty.

    Positive value filters select *relevant* common tokens; one or many
    intersections produce the same single pair. Unknown values never score,
    and explicit negative filters select known guests without that token.
    """
    criterion = Criterion.model_validate(rule.criterion)
    scope = criterion.scope or ("within" if within else "all")
    known = [g for g in guests if guest_tokens(g, criterion.field)]
    selected = {g.id for g in known if match_guest(g, criterion)}
    signatures = {g.id: pair_value_signature(g, criterion) for g in known}
    for a, b in combinations(known, 2):
        same_family = guest_value(a, "party") == guest_value(b, "party")
        if (scope == "within" and not same_family) or (scope == "across" and same_family):
            continue
        same_value = bool(signatures[a.id] & signatures[b.id])
        if rule.polarity == "reward":
            if same_value and a.id in selected and b.id in selected:
                yield a, b
        elif not same_value and (a.id in selected or b.id in selected):
            yield a, b


def relation_points(rule: "GenericRule", fulfilled):
    """Signed score for one explicit together/apart relation.

    A reward pays for fulfillment; a penalty charges nonfulfillment.
    Both integers and CP-SAT linear expressions use this equation.
    """
    return rule.weight * (fulfilled if rule.polarity == "reward" else fulfilled - 1)


@dataclass(frozen=True)
class CriterionFieldState:
    field: str
    observed: bool
    compatible: bool
    message: str = ""


def criterion_field_state(guests: Sequence[Any], criterion: Criterion) -> CriterionFieldState:
    """Convey absent-column/inert state without guessing or converting missing data."""
    field = criterion.field
    family_tag = False
    if criterion.subject == "family":
        spec = family_field_spec(field)
        if spec is None:
            return CriterionFieldState(field, False, False, f"Unknown family aggregate {field!r}")
        if spec[0] == "size":
            return CriterionFieldState(field, True, True)
        family_tag = spec[0] == "any_tag"
        field = spec[1]
    observed = [guest_tokens(guest, field) for guest in guests]
    found = [values for values in observed if values]
    if not found:
        return CriterionFieldState(criterion.field, False, True,
                                   f"Field {criterion.field!r} is absent; rule matches no guests")
    ordered = criterion.op in ("<", "<=", ">", ">=")
    family_number = criterion.subject == "family" and not family_tag
    # An authored *text* token may look numeric (e.g. "01", "1", "north").
    # Only typed numeric selectors and ordered/numeric aggregates impose numeric
    # compatibility. Imported numeric strings still coerce for those operators.
    def typed_number(value):
        return type(value) in (int, float) and _number(value)

    needs_number = (family_number or ordered or (not family_tag and (
        typed_number(criterion.value) or
        criterion.op == "in" and all(typed_number(v) for v in criterion.value)
    )))
    if needs_number and any(
        ((ordered or family_number) and len(values) != 1) or
        any(not _number(value) for value in values) for values in found
    ):
        return CriterionFieldState(criterion.field, True, False,
                                   f"Field {criterion.field!r} contains nonnumeric values")
    return CriterionFieldState(criterion.field, True, True)


def match_table_pattern(conditions: Sequence[Mapping[str, Any]],
                        *, table_id: str, tables: Sequence[Any],
                        guests: Sequence[Any], guest_tables: Mapping[str, str]) -> bool:
    """Pure counterpart of table-count expressions for fixed-plan verification."""
    table = next(t for t in tables if t.id == table_id)
    present = [g for g in guests if guest_tables.get(g.id) == table_id]
    groups = {g.group_id or "guest:" + g.id for g in present}
    facts = {
        "groups_at_table": len(groups),
        "occupied_seats": sum(g.requires_chair for g in present),
        "empty_seats": table.capacity - sum(g.requires_chair for g in present),
    }
    for condition in conditions:
        fact = condition["fact"]
        if fact == "count":
            c = Criterion.model_validate(condition["criterion"])
            if c.subject != "guest":
                raise ValueError("count() requires a guest criterion")
            value = sum(match_guest(g, c) for g in present)
        elif fact in facts:
            value = facts[fact]
        else:
            raise ValueError(f"Unknown table fact {fact!r}")
        if not compare_value(value, condition["op"], condition["value"]):
            return False
    return True


class GenericRule(BaseModel):
    """Event-owned rule instance. All target and criterion selectors are data."""
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1)
    name: str = ""
    description: str = ""
    color: RuleColor = "auto"
    icon: RuleIcon = "auto"
    enabled: bool = Field(default=True, strict=True)
    engine: Literal["intra", "inter", "venue", "stage"]
    mechanism: str
    mode: Literal["hard", "soft", "staged", "mark"]
    polarity: Literal["reward", "penalty"] | None = None
    weight: int | None = None
    criterion: dict[str, Any] | None = None
    target: str | None = None
    targets: list[str] | None = None
    relation: Literal["together", "apart"] | None = None
    property: str | None = None
    property_scope: Literal["table", "floor"] = "table"
    property_match: Literal["present", "absent"] = "present"
    table: str | None = None
    zones: list[str] | None = None
    tiers: list[dict[str, list[str]]] | None = None
    conditions: list[dict[str, Any]] | None = None
    exclusions: list[str] | None = None
    grade: int | None = None
    selector: Literal["direct", "criterion"] | None = None
    unit: str | None = None
    split_terms: list[dict[str, Any]] | None = None
    # Full v1 payload survives migration for audited, reversible conversion.
    # This field is provenance only and MUST NOT drive the generic engine.
    legacy_source: dict[str, Any] | None = None

    @builtins.property
    def display_name(self) -> str:
        return self.name.strip() or self.id

    @model_validator(mode="after")
    def check(self) -> "GenericRule":
        if not self.enabled:
            return self
        modes = ENGINES.get(self.engine, {}).get(self.mechanism)
        if modes is None:
            raise ValueError(f"Unknown {self.engine} mechanism {self.mechanism!r}")
        if self.mode not in modes:
            raise ValueError(f"{self.mechanism} expects mode in {modes}")
        if self.mechanism == "split_quality":
            if self.weight is not None or self.polarity is not None:
                raise ValueError("Split quality uses term-level weights and polarity")
            split_terms(self.split_terms)
        elif self.mode == "soft":
            if type(self.weight) is not int or self.weight <= 0:
                raise ValueError("Soft rules require a positive integer weight")
            if self.polarity is None:
                raise ValueError("Soft rules require explicit polarity")
            required = SCORING_POLARITY.get((self.engine, self.mechanism))
            if required is not None and required != self.polarity:
                raise ValueError(f"{self.mechanism} requires polarity={required}")
        elif self.weight is not None:
            raise ValueError("Hard, staged and mark rules cannot carry weight")
        if self.criterion is not None:
            Criterion.model_validate(self.criterion)
        for c in self.conditions or []:
            if not isinstance(c, dict) or c.get("fact") not in (
                "groups_at_table", "occupied_seats", "empty_seats", "count"
            ):
                raise ValueError("Invalid table pattern fact")
            if c.get("op") not in OPERATORS[:-1] or type(c.get("value")) is not int or c["value"] < 0:
                raise ValueError("Invalid table pattern comparison")
            if c["fact"] == "count":
                if "criterion" not in c:
                    raise ValueError("count() requires a criterion")
                if Criterion.model_validate(c["criterion"]).subject != "guest":
                    raise ValueError("count() requires a guest criterion")
            elif "criterion" in c:
                raise ValueError("Only count() may carry a nested criterion")
        if self.mechanism in ("criterion_pairs", "own_attribute_grouping",
                              "placement_by_criterion", "property_need", "property_fit") and self.criterion is None:
            raise ValueError(f"{self.mechanism} needs a criterion")
        if self.mechanism in ("criterion_pairs", "own_attribute_grouping"):
            if Criterion.model_validate(self.criterion).subject != "guest":
                raise ValueError("Pair grouping requires a guest criterion")
            if self.polarity is None:
                raise ValueError("Pair grouping requires explicit polarity")
            # None means historical B2 all-pairs / A3 within-family behavior.
            # Explicit within/across have their literal pair-filter meaning.
        if self.mechanism == "pair_relation" and (
            not self.targets or len(self.targets) != 2 or self.relation is None
        ):
            raise ValueError("Pair relation requires two targets and a relation")
        if self.mechanism == "priority_mark" and (
            type(self.grade) is not int or self.grade < 1 or self.selector not in ("direct", "criterion")
        ):
            raise ValueError("Priority mark requires selector and positive grade")
        if self.mechanism == "priority_mark" and (
            (self.selector == "direct" and not self.target) or
            (self.selector == "criterion" and self.criterion is None)
        ):
            raise ValueError("Priority mark needs a direct target or criterion")
        if self.mechanism in ("placement_by_criterion", "property_need"):
            if Criterion.model_validate(self.criterion).subject not in ("guest", "family"):
                raise ValueError("Placement rules require a guest or family criterion")
        if self.mechanism == "property_fit":
            if Criterion.model_validate(self.criterion).subject not in ("guest", "family"):
                raise ValueError("Property fit requires a guest or family criterion")
        if self.mechanism == "priority_mark" and self.selector == "criterion":
            if Criterion.model_validate(self.criterion).subject not in ("guest", "family"):
                raise ValueError("Criterion priority marks require a guest or family criterion")
        if self.mechanism == "table_pattern" and not self.conditions:
            raise ValueError("Table pattern requires conditions")
        if self.mechanism in ("property_need", "property_fit"):
            if not self.property or not self.property.strip():
                raise ValueError("Property mechanism requires a venue attribute")
            self.property = self.property.strip()
        elif self.property_scope != "table" or self.property_match != "present":
            raise ValueError("Property scope and match apply only to property mechanisms")
        if self.mechanism == "locked_assignment" and (not self.target or not self.table):
            raise ValueError("Locked assignment requires target and table")
        if self.mechanism == "tiered_placement" and (not self.target or not self.tiers):
            raise ValueError("Tiered placement requires target and tiers")
        if self.mechanism == "placement_by_criterion" and not self.zones:
            raise ValueError("Placement rule requires zones")
        if self.mechanism == "companionship" and (
            len(self.exclusions or []) != len(set(self.exclusions or []))
        ):
            raise ValueError("Companionship exclusions must be unique")
        return self


def _condition_presets() -> dict[tuple[str, str], list[dict[str, Any]]]:
    """Load reusable disabled rule templates from data, never event rules.

    The catalogue contains no actual family IDs, destination IDs, or automatic
    activation. A caller must create its own new inactive event-owned instance,
    fill the selectors and explicitly enable it through the ordinary validator.
    """
    raw = json.loads(files("seating_optimizer").joinpath("condition_presets.json").read_text(encoding="utf-8"))
    if (type(raw) is not dict or set(raw) != {"schemaVersion", "presets"}
            or type(raw["schemaVersion"]) is not int or raw["schemaVersion"] != 1
            or type(raw["presets"]) is not list):
        raise ValueError("Invalid condition preset catalogue")
    seen: set[str] = set()
    grouped: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for entry in raw["presets"]:
        if (type(entry) is not dict or set(entry) != {"id", "label", "description", "rule"}
                or not isinstance(entry["id"], str)
                or re.fullmatch(r"[a-z][a-z0-9-]{0,62}", entry["id"]) is None
                or entry["id"] in seen
                or any(not isinstance(entry[k], str) or not entry[k].strip()
                       for k in ("label", "description"))
                or type(entry["rule"]) is not dict):
            raise ValueError("Invalid or duplicate condition preset")
        template = entry["rule"]
        if "id" in template or "legacy_source" in template or template.get("enabled") is not False:
            raise ValueError("Condition presets cannot be live instances")
        validated = GenericRule.model_validate({"id": "preset-" + entry["id"], **template})
        key = validated.engine, validated.mechanism
        modes = ENGINES.get(key[0], {}).get(key[1], ())
        if validated.mode not in modes:
            raise ValueError("Condition preset references an unknown mechanism/mode")
        if validated.mode == "soft" and validated.mechanism != "split_quality":
            expected = SCORING_POLARITY.get(key)
            if (type(validated.weight) is not int or validated.weight <= 0
                    or validated.polarity is None
                    or expected is not None and validated.polarity != expected):
                raise ValueError("Invalid weighted condition preset defaults")
        elif validated.weight is not None or validated.polarity is not None:
            raise ValueError("Non-weighted or split-quality presets cannot carry rule points")
        if validated.mechanism == "split_quality":
            # Use the existing shared structural defaults, never duplicate
            # weights in a catalogue preset or invent a new scoring recipe.
            terms = (validated.split_terms if validated.split_terms is not None
                     else [term.model_dump() for term in DEFAULT_SPLIT_TERMS])
            split_terms(terms)
            entry = {**entry, "rule": {**template, "split_terms": terms}}
        if (validated.target or validated.table or validated.zones or validated.exclusions or
                any(validated.targets or []) or any(
                    tier.get("zones") or tier.get("tables") for tier in validated.tiers or []
                )):
            raise ValueError("Condition presets cannot carry event-specific targets or places")
        seen.add(entry["id"])
        # Keep the partial template, including explicit nulls for disabled
        # selectors/points. Editor assigns the event Rule.id on explicit add.
        grouped[key].append(entry)
    return grouped


def mechanism_catalog() -> list[dict[str, Any]]:
    """One discoverable mechanism catalogue; reusable conditions are data only."""
    presets = _condition_presets()
    return [{"engine": engine, "mechanism": mechanism, "modes": list(modes),
             **({"default_split_terms": [term.model_dump() for term in DEFAULT_SPLIT_TERMS]}
                if mechanism == "split_quality" else {}),
             **({"property_predicate": {
                 "scopes": list(PROPERTY_SCOPES), "matches": list(PROPERTY_MATCHES),
                 "defaults": {"property_scope": "table", "property_match": "present"},
             }} if mechanism in ("property_need", "property_fit") else {}),
             **({"presets": presets[engine, mechanism]} if presets[engine, mechanism] else {}),
             "polarities": ([SCORING_POLARITY[engine, mechanism]]
                            if (engine, mechanism) in SCORING_POLARITY else
                            ["reward", "penalty"] if "soft" in modes else [])}
            for engine, mechanisms in ENGINES.items()
            for mechanism, modes in mechanisms.items()]


def split_dominance_warnings(rules: Sequence[GenericRule], *,
                             guest_count: int, table_count: int) -> list[str]:
    """Conservative ordinary-pool bound. Report; NEVER modify entered weights."""
    active = [r for r in rules if r.enabled and r.mode == "soft"]
    split = next((r for r in active if r.engine == "intra" and r.mechanism == "split_term"), None)
    if split is None:
        return []
    ordinary = 0
    for rule in active:
        if rule is split or rule.mechanism in ("holes_term", "split_quality"):
            continue
        count = (guest_count * (guest_count - 1) // 2
                 if rule.mechanism in ("criterion_pairs", "own_attribute_grouping")
                 else table_count if rule.mechanism in ("table_pattern", "companionship")
                 else guest_count)
        ordinary += count * rule.weight
    return ([f"Split weight {split.weight} is too close to conservative ordinary pool "
             f"{ordinary} (90% threshold); operator must review split dominance"]
            if ordinary * 10 >= split.weight * 9 else [])
