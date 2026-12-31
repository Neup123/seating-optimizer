# Historical condition catalog and reusable attribute rules

Source review: live main `665a819c9e3a6e318d164b3b6934ccc5bdc37641`, 31 December 2026. The owner inventory, including the 18 historically specified instances, is preserved in [the Phase 1 migration ledger](generic-engines-phase1-migration.md). This is an implementation-coverage map, **not** a rerun of historical plans or an inventory of customer data. The original external 230-person corpus/29 verdict values are not checked in.

| Historical condition | Existing data primitive |
| --- | --- |
| Cohen–Levi apart, Anna–Maria together | `inter / pair_relation`, apart/together, hard; same table unless the admitted oversized adjacent-table exception applies ([#31](https://github.com/Neup123/seating-optimizer/issues/31), [#56](https://github.com/Neup123/seating-optimizer/issues/56)) |
| Wheelchair needs accessible table | `venue / property_need`, exact selected mobility criterion plus table tag, hard or weighted ([#9](https://github.com/Neup123/seating-optimizer/issues/9)) |
| Clan Upper, seniors Ground | `venue / placement_by_criterion`, selected guest criterion and allowed/preferred floor set |
| Hebrew grouping / Hebrew unwanted mixing | `inter / criterion_pairs`, selected criterion and scope, operator-chosen reward / penalty; never a context-free mixed-family penalty |
| Minimise family splitting | `intra / split_term`, per additional table; `split_quality` separately composes prioritised extra portions, adjacent-capacity reward and dilution penalty ([#62](https://github.com/Neup123/seating-optimizer/issues/62), [#63](https://github.com/Neup123/seating-optimizer/issues/63), [#83](https://github.com/Neup123/seating-optimizer/issues/83)) |
| Avoid holes | `venue / holes_term`, penalty per empty chair on occupied tables |
| Avoid lonely floor | `inter / companionship`, penalty per non-excluded lone group while another floor is occupied ([#70](https://github.com/Neup123/seating-optimizer/issues/70)) |
| Clan Upper before Ground; Levi not Ground first | `venue / tiered_placement`, ordered location sets, not a large ordinary weight ([#71](https://github.com/Neup123/seating-optimizer/issues/71)) |
| Small families below 4 grade 2; named guest grade 1 | `stage / priority_mark`, criterion or direct family; only the operator confirms any unseated family ([#64](https://github.com/Neup123/seating-optimizer/issues/64), [#65](https://github.com/Neup123/seating-optimizer/issues/65)) |
| Capacity ceiling | Structural table chair count; retired as a pseudo-rule, never disabled or overridden |
| Couples/singles prefer designated table | `venue / property_fit`, `party_size <= 2` and `small_group_priority`, optional weighted reward ([#29](https://github.com/Neup123/seating-optimizer/issues/29)) |
| Lonely last seat | `inter / table_pattern`, AND of group count = 1 and empty seats = 1, optional penalty ([#32](https://github.com/Neup123/seating-optimizer/issues/32)) |
| Wheelchair guest fixed to G3 | `venue / locked_assignment`, exact stable family/table identity; manual hard instruction |

All 18 historical records are accounted for: 17 data instances and one structural capacity retirement. The shipped machine-readable [`condition_presets.json`](../src/seating_optimizer/condition_presets.json) offers 27 editable, inactive example conditions using those generic primitives. The coverage mapping is checked by `tests/test_attribute_condition_primitives.py`; the old capacity pseudo-rule is intentionally not an activatable preset. Current generic engines also support own-attribute grouping within a family, exact numeric family aggregates and separate split-family mixing. Existing interactive move/swap/split/chain proposals are not automatic exclusion rules ([#54](https://github.com/Neup123/seating-optimizer/issues/54)).

## Attribute extension

The new requirement is a reusable extension of existing comparison and venue-property primitives, not another family-specific rule shape: choose a guest field or a family-wide observed tag criterion, a table or floor property destination, and whether that property must be present (match) or absent (conflict). Specify hard, or the mechanism's existing weighted semantics; the destination fact itself is passive and contributes no score. Existing and custom tokens share one vocabulary and case-insensitive comparison while preserving display spelling. A comma-separated value is a set of exact trimmed tokens, never a substring wildcard. Blank and duplicate tokens cannot create extra weighting. Unknown or absent fields do not silently satisfy a negative criterion.

Example configurations: a family with any member's `needs` token Quiet can be required to use a floor tagged Quiet; a family tagged Active can be required to avoid that same floor attribute. The identical form can select Table rather than Floor and apply a table attribute such as Aisle. A named-family selector, observed/exact token, or multi-value membership filter changes only the instance data. This extension deliberately links a selected condition and a selected destination tag; it does not activate automatic all-token intersection/mismatch rules just because two sides carry tags.

The active v2 registry, evaluator and solver remain the meaning of rule records. Legacy v1 soft property reward vs v2 unmet-need penalty is the documented existing distinction, not a new special case. New rule instances are inactive until enabled. Canonical venue records own floor/table properties; geometry mirrors are synchronized at boundaries ([#87](https://github.com/Neup123/seating-optimizer/issues/87)). Known vocabulary is selectable, with an explicit custom entry path ([#93](https://github.com/Neup123/seating-optimizer/issues/93), [#134](https://github.com/Neup123/seating-optimizer/issues/134)).

Rule name, description, color and icon are portable presentation metadata, independent of the scoring predicate. An automatic appearance uses the condition's scope; operators can choose from finite accessible styles. Scoring surfaces show signed numeric contributions and an explicit magnitude scale, not a color-only interpretation or inferred per-family points. A hard condition remains a constraint, never a large soft score.

The synthetic browser acceptance is a new bounded proof, not a legacy-event recreation. It demonstrates import, manual family attributes, floor/table attributes, an explicit matching/conflicting rule and an all-seated solution; full-page PNG captures are for independent operator visual review. See `tests/browser/seat-attribute-operator.spec.mjs`.
