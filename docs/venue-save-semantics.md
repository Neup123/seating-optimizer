# Venue editor: saved, draft and server validation

The venue editor stores each table's capacity and drawing together, and
mirrors each floor's attributes between the canonical zone and portable map.
Ordinary edits to existing items are **auto-applied only after validating
the entire proposed layout with the existing `/v1/layouts/import` API**.
New floor/table drafts still commit locally via their explicit Create/Add
actions; complete configuration validation and solve check the resulting
data.

1. While editing a field, the editor visibly reads **Editing draft**.
2. On change, the editor submits the complete candidate venue geometry and table metadata for server validation, without mutating the active layout yet.
3. If the server rejects it, the current table and layout remain unchanged, the unsaved value stays in the text field, and the inline status says **Not saved** with the reason. Correct the input and try again; there is no half-applied table edit.
4. On a successful response, the editor atomically commits the capacity, properties, priority flag, shape and coordinates, and shows **Server validated**.
   When imported chair counts are incomplete, the API still validates the
   entire proposed geometry without incomplete table metadata; the existing
   zones are passed solely as a fallback for omitted floor properties. The editor saves valid edits locally but does not show the full server-validation badge until table metadata is complete. Rejected geometry never becomes part of the saved map.
5. Dragging, resizing or keyboard-moving a drawing validates a separate geometry candidate before committing; the field-editor validation badge is cleared. A rejected or cancelled gesture leaves the saved drawing intact. Inline name editing uses the same layout-validation endpoint and never rekeys a table.

For floor attribute edits the same validation receives the proposed
`Zone.properties` and `FloorLayout.properties` together. Only an exact
validated floor response commits either copy. Concurrent edits to the
same canonical item ignore stale validation responses, including after the
editor has re-rendered. An invalid edit leaves the
canonical floor unchanged and offers **Retry save**; an uncommitted typed
attribute remains a draft. Table attribute edits use the existing complete
table candidate, and a checkbox emits just one save operation.

The live API remains authoritative. This is not a second independent JavaScript geometry validator; the same API entrypoint is used for import and full-layout validation.

**Coverage:** DOM tests verify server-rejected geometry does not partially commit a valid early field, keeps the draft visible, then succeeds when the server accepts it. The tests do not substitute for real-browser manual drag/reload acceptance or collaborative multiuser editing (not supported).
