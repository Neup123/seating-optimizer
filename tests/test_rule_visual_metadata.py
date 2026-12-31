"""Rule appearance is editable persisted data, never a seating condition."""
from __future__ import annotations

import pytest
from pydantic import ValidationError

from seating_optimizer.generic_evaluator import score_fixed_plan
from seating_optimizer.models import Guest, Rule, Table
from seating_optimizer.rule_migration import migrate_instance, migrate_rules, reconstruct_v1_rules


def _old_rule():
    return {
        "id": "language-preference", "shape": "attribute_grouping", "mode": "soft",
        "weight": 4, "parameters": {"attribute": "language"},
        "name": "Custom title", "description": "Owner's note\nUnchanged.",
    }


def test_old_rule_loads_automatic_appearance_and_keeps_description():
    old = _old_rule()
    legacy = Rule.model_validate(old)
    assert legacy.color == legacy.icon == "auto"
    assert legacy.description == old["description"]
    migrated = migrate_instance(old)
    assert migrated.color == migrated.icon == "auto"
    assert migrated.description == old["description"]
    assert migrated.legacy_source == old


def test_explicit_visual_choices_round_trip_and_migrate_without_changing_rule():
    source = {**_old_rule(), "color": "teal", "icon": "people", "enabled": False}
    legacy = Rule.model_validate(source)
    reread = Rule.model_validate_json(legacy.model_dump_json())
    assert reread.color == "teal" and reread.icon == "people"
    assert reread.description == source["description"] and not reread.enabled
    converted, ledger = migrate_rules([source])
    assert converted[0].color == "teal" and converted[0].icon == "people"
    assert not converted[0].enabled
    assert reconstruct_v1_rules(converted, ledger) == [source]


@pytest.mark.parametrize("field,value", [
    ("color", "blue; color:transparent"),
    ("color", "#aabbcc"),
    ("icon", "<svg><script>example</script></svg>"),
    ("icon", "https://example.invalid/icon.svg"),
])
def test_closed_presentation_palette_rejects_raw_css_markup_or_urls(field, value):
    for enabled in (True, False):
        with pytest.raises(ValidationError):
            Rule.model_validate({**_old_rule(), "enabled": enabled, field: value})


def test_appearance_has_no_fixed_plan_objective_or_condition_impact():
    original = Rule.model_validate(_old_rule())
    styled = Rule.model_validate({**_old_rule(), "color": "family", "icon": "star"})
    assert original.model_dump(exclude={"color", "icon"}) == styled.model_dump(exclude={"color", "icon"})
    guests = [Guest(id="a", name="A", attributes={"language": "English"}),
              Guest(id="b", name="B", attributes={"language": "English"})]
    tables = [Table(id="t", zone_id="z", capacity=4)]
    placement = {"a": "t", "b": "t"}
    plain_result = score_fixed_plan(guests, tables, placement, [migrate_instance(original)])
    styled_result = score_fixed_plan(guests, tables, placement, [migrate_instance(styled)])
    assert plain_result == styled_result == (4, {"language-preference": 4})
