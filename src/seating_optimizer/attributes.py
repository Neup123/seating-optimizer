"""Shared passive-attribute value helpers.

The persisted guest contract stays scalar-compatible. Comma-delimited text is
stored as a trimmed display string rather than a new array/object type.
Rule code can inspect distinct tokens explicitly; the helpers assign no
scores, reservations, or eligibility semantics on their own.
"""
from __future__ import annotations

from collections.abc import Mapping

AttributeScalar = str | int | float | bool


def split_attribute_values(text: str) -> tuple[str, ...]:
    """Split comma-delimited text, keep the first spelling of each token.

    Whitespace-only and empty components are ignored; identity of a text
    token is case-insensitive using Unicode casefold. Delimiters do not
    include spaces or punctuation other than commas.
    """
    if not isinstance(text, str):
        raise TypeError("Comma-delimited attribute values need text")
    values: list[str] = []
    seen: set[str] = set()
    for part in text.split(","):
        value = part.strip()
        key = value.casefold()
        if value and key not in seen:
            values.append(value)
            seen.add(key)
    return tuple(values)


def normalize_attribute_value(value: AttributeScalar | None) -> AttributeScalar | None:
    """Canonical storage value; empty text is absent, numeric/boolean stays typed."""
    if value is None:
        return None
    if isinstance(value, str):
        parts = split_attribute_values(value)
        return ", ".join(parts) if parts else None
    if isinstance(value, (bool, int, float)):
        return value
    raise TypeError("Guest attribute values must be text, numbers or booleans")


def normalize_attributes(values: Mapping[str, AttributeScalar | None]) -> dict[str, AttributeScalar]:
    """Normalize scalar values without renaming custom field keys."""
    result: dict[str, AttributeScalar] = {}
    for key, value in values.items():
        normalized = normalize_attribute_value(value)
        if normalized is not None:
            result[key] = normalized
    return result


def attribute_values(value: AttributeScalar | None) -> tuple[AttributeScalar, ...]:
    """Distinct text tokens or one original typed scalar; missing/empty -> ()."""
    if value is None:
        return ()
    if isinstance(value, str):
        return split_attribute_values(value)
    if isinstance(value, (bool, int, float)):
        return (value,)
    raise TypeError("Guest attribute values must be text, numbers or booleans")


def attribute_token_keys(value: AttributeScalar | None) -> tuple[str, ...]:
    """Normalized text comparison keys.

    Consumers that need numeric or boolean type distinctions should use
    attribute_values instead; this helper intentionally produces text keys.
    """
    return tuple(str(part).casefold() for part in attribute_values(value))
