# Venue editor — operator workflow and geometry contract

## Common setup

Open **Venue map**, enter a floor name and create it, or select an existing floor. Canvas width and height are drawing units, not physical measurements. Click **Add table to floor**. The form proposes an unused ID and ten chairs. **Accessible** is an unchecked floor or table attribute, not a seating rule. Shape and small-party priority stay under **Shape and preferences**. New tables spread across non-overlapping slots automatically, including within an optional room polygon. If no free position can fit their full footprint, adjust the layout rather than allowing an overlapping/out-of-room table.

The table list is compact and searchable. Click a row to expand its editor. **Table name** is a human-facing label shown in the map and table list. Double-click the name or the smaller ID on the map (double-tap on touch), or focus the table then press Enter/F2. Type into the on-map field; Enter, ✓ or leaving the editor saves, Escape or × cancels. An empty name restores the default ID label. Editing this name never changes the stable Table ID used by pins, rules, manual instructions, imports, and exports.

An advanced **Change table ID** action is also available when the actual identifier must change. It is deliberately an explicit transaction, not a background autosave: the server validates a candidate configuration before any change is committed. All schema-defined table references (locked assignments, table-tier preferences, legacy pin rules, manual place IDs and guest-table mappings) are rewritten to the new ID together with the drawing and table object. If validation fails, the old ID and references remain intact. Saved independent venue templates are snapshots and are not silently overwritten by renaming an active session.

## Floor and table attributes

Use the visible **Floor attributes** or **Table attributes** section when
creating or editing the matching item. Check an existing attribute, choose
one from the suggestions, or type a new one and press **+** or Enter.
Comma-separated text adds multiple attributes; duplicates are treated
case-insensitively and the first known spelling is preserved. Suggestions
include textual guest attribute values and existing floor/table attributes.
Numeric and Boolean guest fields retain their own types rather than turning
into place tags.

A floor attribute describes that floor, not every table on it. Selecting
**Accessible** or another attribute on a floor does not turn it on for the
tables; choosing attributes never creates or activates a seating rule. Rules
explicitly choose whether a floor or table attribute affects seating.

New floor/table attributes are committed with **Create floor** or **Add
table**. On existing items, selected changes validate and save automatically;
typing a draft alone does not save it. A rejected edit retains the draft
and the current saved attributes. Floor editing offers **Retry save** if
validation fails. Both the solver's canonical floor properties and the map's
portable floor properties are kept together; tables and drawings keep their
existing metadata mirror.

A portable geometry-only import preserves matching existing floor attributes
when the file omits them. An explicit attribute array in the imported file
replaces that floor's attributes, including an explicit empty array. Saved
venue configurations and layout JSON carry the attributes without changing
stable IDs or existing rules.

## Move or resize a table

Drag a drawn table directly to move it; there is no move-mode switch. Touch dragging works on the table itself, while the blank canvas allows vertical page scrolling. A tiny pointer movement counts as selection, not dragging. Drag the small corner square to resize. Keyboard: focus the table in the map; arrow keys move it by 5 canvas units, Shift+Arrow adjusts width or height by 5. Circles retain equal width and height. Changes update the saved layout and invalidate a previously solved seating result, which remains available separately as a clearly outdated, read-only preview. The server validates bounds and any irregular outline against the entire table footprint before accepting a move/resize; on failure the drawing reverts and an error is displayed.

The numeric position and size fields remain available in the selected table editor; edits there are autosaved after backend validation. The browser never silently accepts a drawing that the server rejects.

## Drawing an irregular room

Click **Draw room outline** and click each wall corner on the canvas in order. Use **Undo corner** to remove the last point. Draw at least three corners, then click **Save outline**. A room outline is an optional array of coordinate pairs in the portable `FloorLayout.room_outline` JSON field, shared by the Python model, configuration API, import/export and the browser. Legacy rectangular layouts omit this field.

Outlines must be inside the floor canvas, contain between 3 and 100 corners, enclose a nonzero area, and never intersect themselves. Each table's full bounding rectangle must fit inside the polygon. This deliberately treats ellipse/circle footprints conservatively: if their bounding rectangle would extend through a wall, the placement is rejected even if the curve itself would fit. A failure keeps the uncommitted outline visible so it can be fixed; it does not corrupt the saved floor.

Click **Use rectangular floor** to remove the optional outline only after server validation. Saved configurations and JSON exports retain a validated outline.

## Room markings

Click **Add dashed line**, choose two endpoints on the map (or type their coordinates), then **Save line**. Use **Markings** to remove a specific line. These thin dashed lines are for visual references such as a step, threshold, divider or obstruction; they do not prevent tables crossing them or affect the solver. They are stored per floor in optional JSON `room_markers` (maximum 100 segments); the backend rejects coincident, nonfinite or out-of-canvas endpoints. They survive browser reloads and JSON templates, and appear on the working seating map and floor PDF/SVG. Legacy layouts without markings remain valid. No additional CAD tools or obstacle restrictions were added.

## Interaction transitions

- Idle → pointer pressed → select on release with under-5px motion, or preview after the drag threshold → validate candidate on release → commit/render if valid, otherwise restore original geometry. Pointer cancellation discards the preview. Only the validated commit writes the drawing.
- Idle → inline name edit by double-click/tap or Enter/F2 → save by Enter/✓/blur or discard by Escape/×. The validated name-only transaction writes the display label, never the ID.
- Idle → outline draft **or** marker draft (mutually exclusive) → choose points → explicit save submits candidate to layout API; valid writes to the floor, failed validation leaves saved floor unchanged; cancel discards draft. Switching floors discards the draft.
- Existing selected editor/search layout is retained; no drag mode. Geometry validation is shared with the existing layout-import route. Imported drawings with incomplete chair counts can validate geometry independently until capacity setup completes.

## Coverage and limitations

- Covered: table counts, names, shape/size, move and resize controls, polygon persistence and server validation, legacy rectangular JSON, Python/browser polygon acceptance parity.
- Excluded: photographic floor-plan tracing, wall thickness, door/window CAD tools, polygon vertex drag editing, automatic rearrangement of all tables, assignment to individual numbered chairs. These are not part of Issues #121/#123.
- The independent prototype is kept at `prototypes/venue-editor-121-123.html`; owner approved the design from eight previous screenshots. New desktop and touch acceptance screenshots cover direct drag, inline editing, and markings; final owner review and merge authorization remain separate.
