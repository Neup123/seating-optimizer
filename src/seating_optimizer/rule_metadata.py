"""Finite presentation-only rule appearance tokens shared by both API versions.

'auto' leaves the card appearance at the scope-specific UI default. Values
never carry CSS, markup, an icon URL, a rule selector, a weight or an
eligibility decision. Existing persisted rules omitting both fields remain
valid with their previous optimizer behavior.
"""
from typing import Literal

RuleColor = Literal[
    "auto", "family", "table", "floor", "global", "neutral",
    "blue", "teal", "green", "amber", "rose", "purple",
]
RuleIcon = Literal[
    "auto", "family", "table", "floor", "people", "pair", "check", "avoid",
    "lock", "priority", "split", "capacity", "layout", "star", "info",
]
