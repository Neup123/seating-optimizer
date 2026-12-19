# Venue editor: saved, draft and server validation

The venue editor stores each table's capacity and drawing together. Ordinary field changes are **auto-applied only after validating the entire proposed layout with the existing `/v1/layouts/import` API**.

1. While editing a field, the editor visibly reads **Editing draft**.
2. On change, the editor submits the complete candidate venue geometry and table metadata for server validation, without mutating the active layout yet.
3. If the server rejects it, the current table and layout remain unchanged, the unsaved value stays in the text field, and the inline status says **Not saved** with the reason. Correct the input and try again; there is no half-applied table edit.
4. On a successful response, the editor atomically commits the capacity, properties, priority flag, shape and coordinates, and shows **Server validated**.
   When imported chair counts are incomplete, the API still validates the entire proposed geometry without incomplete table metadata. The editor saves valid edits locally but does not show the full server-validation badge until table metadata is complete. Rejected geometry never becomes part of the saved map.
5. Dragging, resizing or keyboard-moving a drawing validates a separate geometry candidate before committing; the field-editor validation badge is cleared. A rejected or cancelled gesture leaves the saved drawing intact. Inline name editing uses the same layout-validation endpoint and never rekeys a table.

The live API remains authoritative. This is not a second independent JavaScript geometry validator; the same API entrypoint is used for import and full-layout validation.

**Coverage:** DOM tests verify server-rejected geometry does not partially commit a valid early field, keeps the draft visible, then succeeds when the server accepts it. The tests do not substitute for real-browser manual drag/reload acceptance or collaborative multiuser editing (not supported).
