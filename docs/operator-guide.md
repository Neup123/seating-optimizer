# Operator guide — seating optimizer

This guide describes the current browser planner. It is not a registration, CRM or messaging tool. Start locally at `http://127.0.0.1:8000/` after following [installation and acceptance](install-and-acceptance.md). Names and labels in the UI are English.

## Before importing

Keep an original copy of the registration CSV/XLSX outside the browser. Each row should identify a registration, party size and any attributes needed for placement. Check individual names and party grouping. **Never use a previously saved pin or pair rule without verifying that its target is still the intended person/party after edits to an imported guest sheet** (issue #57).

## 1. Guest import

1. Open **Guest import**; choose a CSV/XLSX file. Review the preview's detected source column mappings and sample values.
2. Correct mappings for the registered name, party size, optional group name/ID and free-form attributes. Keep stable IDs where the source supports them; do not confuse ID with the visible name.
3. Click **Confirm preview**, then **Import guests**. Changing a mapping requires a fresh confirmation. If row errors appear, correct the source or mappings and confirm again; failed imports do not silently accept rows.
4. Inspect totals and party names before adding rules.

## 2. Venue map

1. Open **Venue map**; create named floors with canvas dimensions, or import a saved JSON/SVG geometry.
2. Add numbered tables to each floor. Give each its own capacity; the capacity is the maximum chairs, not an average size.
3. Drag tables directly; use the corner handle to resize, or the exact X/Y/width/height fields. Double-click (double-tap on touch) a table name or ID to rename its visible label on the map. Add dashed line markings for room features. See the [venue editor guide](venue-editor.md) for all controls and limitations.
4. Add optional floor and table attributes, such as a step-free floor, an accessible table or a quiet corner. These are passive tags. Use the existing attribute suggestions or enter your own; floor tags and table tags are different facts. A tag or small-group priority marker does not itself grant a score unless the corresponding consideration is active. The canonical venue and its layout carry the same tag data.
5. Validate the complete layout. If geometry fails, repair the referenced table; do not proceed on an invalid map.
6. Export a standalone layout/configuration JSON as a reusable backup rather than relying only on local browser storage.

## 3. Create and prioritize rules

Start with an empty rule list and create only the considerations relevant to this
event. Table capacities and the integrity of registered parties remain enforced;
the software does not invent preferences for you.

1. Open **Rules**, choose **Applies to** and **Rule type**, and add a rule.
   You can start from an example or a custom rule. For a table occupancy
   pattern, choose **Table composition**. The new editor opens beside the
   create controls on the same page. Every new rule starts as an inactive
   draft, including examples. The planner does not choose a family, place
   or property for you when the rule needs an explicit choice.
2. Each rule shows its current sentence and whether it is active. Choose
   **Edit** to open it in place. The sentence stays visible and updates with
   your choices. The headers summarize all three parts; open just one to edit:
   - **Who**: the people, family or other group the condition applies to.
     Criteria can use family age, family size or imported/custom attributes.
     A comma-separated text field keeps multiple known values.
   - **Where or with whom**: target floors, tables, properties or another
     family, as the rule type permits. A place can require or avoid a tag.
   - **Strength & look**: requirements, points or ranking as applicable.
     Expand appearance for name, description, color or icon. These labels
     do not affect mode, weight, eligibility or score.

   Where shown, counts are matches in the loaded data, not assigned seats
   or a predicted score. Changes are saved in place; **Done** closes the
   editor and returns to the same rule. Opening, editing or closing a rule
   does not switch it on.
   A new criterion starts at **Any known value**, not the first imported value.
   Choose an imported or custom value to narrow it. Some comparisons require
   a value before you can enable the rule. For table patterns,
   add multiple conditions to require them together (AND).
3. Choose a **hard** requirement only when no plan violating it is acceptable.
   For a soft rule, choose its available reward/penalty direction and relative
   point weight. The scoring unit matters: a per-pair reward can fire many
   times, while a per-table condition may fire only a few times.
   For a named pair a reward pays when the relationship is fulfilled; a penalty
   charges when it is unmet. When a together-linked set cannot fit at one table,
   the existing adjacency exception may seat whole constituent families at
   connected neighbouring tables. A criterion-pair reward counts selected
   same-value pairs; a penalty counts differing-value pairs with at least one
   selected guest, excluding unknown attribute values. A guest-based family
   fit or priority selector applies when any member matches.
   The light/normal/strong weights are presets, not absolute ranking guarantees.
   The split penalty, placement tiers and low-priority marks have the special
   semantics described in [scoring principles](scoring-principles.md).
4. Enable the rule when its settings are correct. To reuse its structure for a
   different condition or family, duplicate it and review the new inactive
   draft before enabling it. Disabling preserves its configuration but excludes
   its score and constraints from solving.
5. Check every named family, criterion and table property after replacing guest
   data or venue configuration. Never assume a previous spreadsheet row is still
   the same party.
6. Optimize directly from Rules or the seating-plan screen. The seating plan's
   score breakdown reports each applied soft rule's contribution, and the Rules
   screen displays those results. After a draft or configuration change, an old
   result is not proof of the effect of your updated rules. Optimize again and
   compare the placement and contributions; use the table/people/floor views to
   verify the result, not just the total number of points.

A rule can affect the seating but does not choose who is not seated. Capacity
shortages and conflicting hard rules require a human decision, never implicit
exclusion. The rule engine and fixed-plan evaluator are the source of truth
for all scores.

## 4. Optimize and inspect

1. Open **Seating plan** and run the solve. Submit guests, venue, current rule instances and the configured time limit.
2. Read the status carefully: **OPTIMAL** proves the best result for the modeled objective; **FEASIBLE** satisfies hard rules but may improve with longer search; **INFEASIBLE** means no solution under the present hard constraints; **UNKNOWN** did not confirm a solution within the limit; **needs_review** requires an operator decision about pending families.
3. Inspect the table view and floor view; use search, floor filters and selection checkboxes. Selecting a person is different from selecting their whole party.
4. Review the reasons and compromise information before printing. Condition icons and background colors distinguish the configured conditions. Score rows show the exact signed points: losses extend left and gains right on a compressed magnitude scale, so small nonzero values are still visible next to large scores. The bar length is not a linear point ratio; compare the exact amounts printed alongside the bars. Zero has no filled bar. Hard requirements are not weighted and have no invented score. Only actual per-table pattern results and recorded assignment reasons are displayed as such; general rule scores belong to the full plan, not to an arbitrary table or person. A rule can change the assignment and the resulting score.
5. For a blocked placement, examine capacity and rule constraints rather than trying to force invalid output.

## 5. Reassign, pending guests and overflow

1. Select the party or person in the working view; choose **Move to** or **Not here** to request solver-checked alternatives.
2. Check the proposed alternative's affected parties and warnings, then explicitly apply a chosen option. Reassignment is solved against the actual constraints.
3. An unseated low-priority family can appear in **needs_review**. The review list and operator-selected not-seated export are separate from the main assignment.
4. To move a whole party to the not-seated list, select the *whole party* and confirm the removal. A single-person selection never silently excludes the full family.
5. Changes to guests, map or rules invalidate previously solved assignments; rerun the solver and recheck reports.

## 6. Export, print and preserve

- Print the per-table cards, people lists, grouped lists, not-seated list and floor-map PDF/SVG as appropriate. The plan contains **table assignments**, not numbered chairs within a table.
- Use JSON export for machine-readable results and full configuration JSON for reusable venue/rule setup.
- Solved outputs retain floor names and the canonical venue attributes. Table/floor metadata is shown separately from guest details; complete venue tags remain in the JSON and HTML exports. To include guest attributes such as language in printed lists, explicitly select those fields in print settings; private/custom guest fields are not printed by default.
- The current browser stores a local session in `localStorage` and may restore it after reload. The API stores no server-side account history. On a shared browser, clear site data when appropriate and treat PDFs and source spreadsheets as sensitive event records.
- Printed seating plans should be checked against registration totals, party identity, chair capacity, pending/unseated guests and last-minute changes.

## Common problems

| Symptom | Action |
| --- | --- |
| Mapping or import errors | Correct column mapping/source row and import again |
| Old pair or pin target looks wrong | Inspect the actual current group ID/name and recreate the rule; #57 tracks stability |
| Table cannot be placed | Check floor size and existing geometry; #60 tracks automatic first placement |
| Solver infeasible | Check hard restrictions, adjacency, individual table capacities and group size |
| Plan feasible but scattered | Compare solve time and split quality; #62/#63/#83/#84 track objective guarantees |
| Pending review | Inspect the operator's choices; do not print an incomplete seating result as fully assigned |
| Reload failed to restore | Recover original source and exported configuration; browser storage is not a backup |

No direct network exposure is supported without an authenticated gateway and security review (issue #86). This guide documents operator controls; it does not substitute for an event-specific QA run.
