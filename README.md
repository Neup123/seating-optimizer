# Seating Plan Optimizer

**Phases 1–3: explainable seating optimization with a visual API client.** The Python core contains the CP-SAT solver, rule models, guest and venue importers, structured per-floor geometry and pluggable exports. FastAPI exposes every capability, while the responsive browser client handles input, editing and presentation only. Individual seat ordering remains out of scope.

The approved [build brief](docs/build-plan.md) is the authoritative project plan across all phases.

For the implemented component/data flow, browser persistence, local-only API trust boundary, and verification workflow, see the [architecture and operational boundaries](docs/orientation.md).

**License:** [LICENSE](LICENSE) is the owner's Business Source License 1.1, including the Additional Use Grant. Read it before production use.

## Operator and project guides

- [Installation, upgrade, and acceptance checklist](docs/install-and-acceptance.md)
- [Operator guide: import, venue, rules, seating, reassignment, and print](docs/operator-guide.md)
- [Architecture decision record: fork-first solver selection](docs/adr-001-solver-selection.md)
- [Architecture and trust boundaries](docs/orientation.md) (introduced in PR #100; merge that PR before relying on this link).

## Working browser interface

Screenshots were captured from the running FastAPI browser client with synthetic event registrations. They illustrate the current flow; no guest-identifying production data is included.

| Guest import | Venue editor |
| --- | --- |
| ![Guest column mapping](docs/screenshots/guest-import.jpg) | ![Populated table map](docs/screenshots/venue-editor.jpg) |

| Rule configuration | Working seating plan |
| --- | --- |
| ![Rule editor](docs/screenshots/rules.jpg) | ![Solver plan](docs/screenshots/working-plan.jpg) |

![Print-preview from the solved plan](docs/screenshots/print-preview.jpg)

## Installation

Python 3.11+ is required.

    python -m venv .venv
    . .venv/bin/activate
    python -m pip install -e ".[api,test]"
    python -m pytest -v -s

Serve the API, visual planner and Scalar API reference together:

    uvicorn seating_optimizer.api.app:app --host 127.0.0.1 --port 8000

Open http://127.0.0.1:8000/ for the **visual planner**.

The docs are served at http://127.0.0.1:8000/docs, using **Scalar** (not Swagger). The checked-in OpenAPI 3.1 YAML is served at /openapi.yaml.

## Python code example

    from seating_optimizer import Guest, Problem, Rule, Table, Zone, solve, render

    problem = Problem(
        session_id="friday-dinner",
        zones=[Zone(id="ground", name="Ground floor"),
               Zone(id="upstairs", name="First floor")],
        tables=[Table(id="T1", zone_id="ground", capacity=4),
                Table(id="T2", zone_id="upstairs", capacity=6)],
        guests=[
            Guest(id="alice", name="Alice", group_id="family-1",
                  attributes={"language": "English", "mobility": "wheelchair"}),
            Guest(id="bob", name="Bob", group_id="family-1",
                  attributes={"language": "English"}),
            Guest(id="cara", name="Cara", attributes={"language": "French"}),
        ],
        rules=[
            Rule(id="access", shape="zone_restriction", mode="hard",
                 parameters={"attribute": "mobility", "value": "wheelchair",
                             "zone": "ground"}),
            Rule(id="languages", shape="attribute_grouping", mode="soft",
                 weight=6, parameters={"attribute": "language"}),
            Rule(id="fill", shape="fill_efficiency", mode="soft", weight=2),
        ],
    )
    plan = solve(problem)
    print(plan.status, plan.total_score)
    print(render(plan, "table"))
    full_plan_json = render(plan, "json")

Every meal sitting has its own Problem and session_id; zones and tables can be reused. Every table has its own chair capacity, enforced as a hard ceiling. Groups are atomic by default. Only a lone group larger than every single table may split across a connected set of adjacent table drawings on one floor; all other groups remain unsplit.

The v1 solver uses optimal, feasible, infeasible and unknown. The staged solver can additionally return needs_review when operator placement decisions remain outstanding. Infeasible plans report a sufficient (not necessarily minimal) named conflicting-constraint set. Unknown means the solve timed out without a feasible plan, **not** proven infeasibility. Configurable SolverConfig fields: time_limit_seconds (default 5), workers (default 8) and random_seed.

## Operator-defined rule records

In the legacy v1 interface, rule records contain an id, shape, mode (including hard, soft, mark and staged), parameters, optional operator-facing name and description, and an enabled switch. Soft scoring rules use a positive weight; disabling a rule preserves its configuration without applying it. The current browser editor uses the v2 generic mechanism registry rather than the legacy shape picker. No scoring weights are hardcoded. Attributes are user-defined data keys and scalar values; new kinds require no code changes.

| Shape | Parameters | Interpretation |
| --- | --- | --- |
| attribute_grouping | attribute; optional value | Per same-value guest pair at the same table, earn the rule's weight. Hard mode requires these groups together. |
| zone_restriction | attribute, optional value, zone or allowed_zones | Hard: only allowed zone(s). Soft: each matching guest earns points when their whole group uses an allowed zone. |
| pair | left, right, relation: together or apart | Hard or weighted relationship between guest IDs, group IDs or unique guest names. |
| capacity | none | Always hard, enforced per table even if no explicit rule record exists. |
| fill_efficiency | none | Penalize empty chairs at **occupied** tables (holes), by its weight. Completely unused tables are not penalized. |
| pin | target, table | Hard pin for any member or their group, respected on re-solve. |

Hard zone restrictions propagate from any guest to the **entire** group, including all portions of an oversized adjacent-table split. Contradictory restrictions lead to an infeasible result, not a hard-rule violation. A weighted rule contributes points only when its condition holds; the plan includes per-group rule-based reasons with contributed points, score breakdown per soft rule, compromises for forgone preferences, and remaining chairs per table. Shared pair points are distributed fairly in assignment-level reasons.

For infants who remain with their family but do not require a physical chair, see [Lap infants and chair capacity](docs/lap-infants.md). Infants are counted as guests but not seats only when explicitly marked; age labels never silently change capacity.

## CSV and XLSX import

One spreadsheet row represents one registration with required name and size columns. A size of 3 creates three uniquely identified guests under one group_id. The source header to canonical target manual mapping is always available, including free-form targets such as attribute.food:

    from seating_optimizer import import_registrations

    csv_bytes = b"Guest Name,Party Size,Language\nFamily Alpha,3,English\n"
    automatic = import_registrations(csv_bytes, "guests.csv")
    assert not automatic.has_errors
    manual = import_registrations(
        b"Participant,Count,Allergies\nAlice,1,Peanuts\n",
        "guests.csv",
        mapping={"Participant": "name", "Count": "size",
                 "Allergies": "attribute.allergies"},
    )

The optional **Group name** mapping target (`group_name`) supplies a display label for a party, separately from **Group ID** (`group_id`), which identifies which rows belong together. For example, individually named rows `Alice Green` and `Bob Green` can share Group ID `greens` and Group name `The Greens`. Without a distinct party-name column, the display uses a neutral count-bearing header such as `Party — 2` and lists each named member once. A single multi-person registration (such as `Huge Clan,12`) continues to use its registration name as the party label, with `6/12` fractions when split. The JSON plan retains the original group ID and the distinct `group_name` field (or `null` if unnamed).

Default auto-detection aliases are data in src/seating_optimizer/header_aliases.json. Pass an aliases dictionary to replace them. Manual mappings override auto-detection. Unknown source columns with values are preserved as free-form attributes, not discarded. ImportResult contains guests, effective mapping, rows seen/imported and row-numbered errors and warnings. Missing/invalid sizes, duplicate names and malformed rows are reported. Duplicate registrations are not silently merged. **Correct reported errors before solving.**

## REST (headless parity)

- POST /v1/import: JSON body with filename and base64 content_base64, optional mapping (source-header to target) and header_aliases. Returns ImportResult.
- POST /v1/solve: JSON Problem body. Returns Plan with status and reasons, even on infeasible cases.
- POST /v1/exports/table: JSON Plan body. Returns text/plain table-by-table guest list with reasons and compromises.
- POST /v1/exports/json: JSON Plan body. Returns the complete application/json Plan.
- POST /v1/exports/people-list/html: solved Plan body; query `group_by=combined|floor` and `include_reasons=false|true`. Print-ready, downloadable HTML showing each person’s exact table and group assignment.
- POST /v1/exports/table-list/html: solved Plan body; query `group_by=combined|table` and `include_reasons=false|true`. Print-ready, downloadable HTML showing the groups and people at each table (including empty tables).
- POST /v1/layouts/import: JSON array of base64-encoded structured JSON and/or numbered SVG layout files; optional zones and tables validate references. Returns VenueLayout.
- POST /v1/exports/floor-map/svg: Plan with layout; returns standalone SVG documents, one per floor, in a JSON bundle.
- POST /v1/exports/floor-map/pdf: Plan with layout; returns a vector PDF with one page per floor.
- POST /v1/exports/table-cards/pdf: Plan; returns an A5 landscape PDF, one card per table.
- GET /healthz, GET /openapi.yaml, GET /docs.

A minimal client can save a problem to problem.json and send:

    curl -s http://127.0.0.1:8000/v1/solve \
      -H 'content-type: application/json' -d @problem.json > plan.json
    curl -s http://127.0.0.1:8000/v1/exports/table \
      -H 'content-type: application/json' -d @plan.json

The API has no persistent state and no history dependency. An integration can pass an updated problem to solve again with pins added or edited. The Python render(plan, format, renderers=...) hook accepts a caller-provided renderer mapping. Built-in formats are table, json, floor-map-svg, floor-map-pdf and table-cards-pdf.

## Verification

The suite includes unit tests for each rule, atomic grouping and wheelchair-family propagation, unique table capacities, contradictory hard rules naming conflicts, soft compromises, fill efficiency and re-solve pins. Import tests cover CSV, XLSX, manual mapping, auto-detection and malformed data. API tests validate live routes and JSON responses against the checked-in YAML and verify Scalar documentation. The golden scenario generates **120 guests in 60 families**, three languages, mixed age layers, a wheelchair family, two floors and 12 differently located tables; it checks all hard invariants and prints GOLDEN_120_SOLVE_SECONDS in the test logs.

The solver targets a few seconds for practical events around 300 guests, subject to instance difficulty, hardware and time limit. A feasible plan is not misreported as optimal.


## Phase 2 — venue geometry and printable exports

VenueLayout is optional data on Problem and is returned unchanged on Plan when solved. Each FloorLayout contains a zone_id, width, height and drawings for zero or more tables. A TableDrawing has table_id, x, y, width, height and shape (rectangle, ellipse or circle). Coordinates have a top-left origin in a floor canvas of the specified dimensions. Tables still belong to exactly one zone and retain their own hard chair capacities. Layout never changes the solver objective or constraints.

Validation rejects duplicate floor/table drawings, drawings outside the floor, negative or zero dimensions, noncircular circles and tables on a mismatched floor. Partial layouts can be saved and solved but the floor-map exporters require a drawing for every table, failing explicitly instead of silently omitting assigned groups. Table cards do not require a layout.

### Structured JSON and numbered SVG draft import

See examples/layout.json for a full two-floor structured geometry file and examples/numbered-ground.svg for a single-floor numbered SVG draft.

    from seating_optimizer import import_layout, import_layout_files, solve
    from seating_optimizer import render_floor_svg, render_floor_pdf, render_table_cards_pdf

    layout = import_layout(open("examples/layout.json", "rb").read(),
                           "layout.json", zones=problem.zones, tables=problem.tables)
    plan = solve(problem.model_copy(update={"layout": layout}))
    floor_svg_pages = render_floor_svg(plan).pages
    floor_pdf_bytes = render_floor_pdf(plan)
    cards_pdf_bytes = render_table_cards_pdf(plan)

A structured JSON layout contains a floors list; each floor contains its zone_id, dimensions and tables list. A numbered SVG draft is converted to equivalent JSON data when:
- The SVG root has data-zone-id and viewBox with a zero origin (e.g. 0 0 600 400).
- Every numbered table is a g element with data-table-id matching the actual venue table, containing precisely one rect, ellipse or circle and, optionally, a text label matching that ID.
- No SVG transforms or external entities are used. The importer rejects unsupported transformations and ambiguous labels instead of making guesses.

Multiple draft SVGs and/or JSON layouts may be combined by import_layout_files in Python or by POST /v1/layouts/import with a list of base64 file entries. The same layout records are usable directly by future visual clients.

Raster scans, unannotated PDF sketches and arbitrary unlabeled SVGs require operator-guided annotation/conversion; Phase 2 does not attempt OCR or guess table identities. This limitation is deliberate.

### Exports and headless API parity

- Floor-map SVG: one standalone SVG page per floor, with every group label printed inside its assigned table drawing. Table/group identifiers are available in data-table-id and data-group-id attributes for verification and later editor reuse.
- Floor-map PDF: matching vector geometry, one printable page per floor, including assigned group names.
- Table cards PDF: one A5 landscape card per table, including empty tables; shows table/zone, occupied seats, all families and their guest names.

In Python, render(plan, "floor-map-svg") returns a JSON string of pages and render(plan, "floor-map-pdf") or render(plan, "table-cards-pdf") returns PDF bytes. The same three operations are available in REST with typed OpenAPI YAML rendered by Scalar. All existing Phase 1 imports and render formats remain valid.

Print renderers report an error instead of dropping names when layouts are too small. PDF output prefers installed Unicode TrueType fonts, and uses the built-in font when available; deployments without a Unicode font must provide a suitable system font to print non-Latin guest names. SVG preserves Unicode directly.

### Open questions preserved from the approved build plan

Individual seat ORDER is out of scope. Multiple sittings remain separate solves over the same fixed venue. Joining or splitting physical tables per event remains undecided and is not implemented. Phase 3 adds the visual API client; the core/REST parity remains intact.


## Phase 3 — browser planner (no UI-only optimization)

The no-build, English-language browser interface ships with the FastAPI application at the root URL (/). It requires no frontend framework or Node.js at runtime; JavaScript, CSS and HTML are packaged with the Python API.

**Workflow:**

1. **Guest import:** choose CSV/XLSX. The browser sends the file to POST /v1/import/preview and shows every source column, automatically detected mapping and sample values. Correct header-to-field mapping manually, including free-form attribute fields. Click **Confirm preview**, then **Import guests**. POST /v1/import performs the actual import and returns every validation issue. Imports containing errors are blocked in the UI, not silently merged or discarded.
2. **Venue map editor:** create floors and numbered tables with independent chair counts; position rectangles, ellipses or circles by dragging or entering exact coordinates. Import structured JSON or annotated SVG files through POST /v1/layouts/import. Validate the edited layout through that same endpoint and export the JSON geometry to reuse in code or future edits.
3. **Rule editor:** the current browser loads the generic engine/mechanism registry from GET /v2/rules/catalog. Select an engine and mechanism before adding a rule; edit its name, enabled state, effect, weight and criterion fields as appropriate. Legacy v1 rule shapes remain available through GET /v1/rules/catalog, but they are not the active browser rule creation model. The browser does not independently compute solver scores.
4. **Solve and review:** the current client sends a complete generic problem to POST /v2/solve. A v1 solve endpoint remains available for legacy consumers. View the server's status, rule-by-rule reasons, compromise report and table utilization. Switch between the classic table export, SVG floor maps, printable PDF table cards and complete JSON plan. Download vector floor-map PDF or table-card PDF. Every plan view comes from the API, including the /v1/exports/table, /v1/exports/floor-map/svg, /v1/exports/floor-map/pdf, /v1/exports/table-cards/pdf and /v1/exports/json endpoints.

The UI does not manage registration systems, payments, messaging, CRM, or user accounts. It **does persist the active planning session and saved templates in browser localStorage** (keys `seating-optimizer:session:v2` and `seating-optimizer:templates:v2`), which may contain names, guest attributes, file content and plans. Reloading usually restores the session rather than clearing it. This is local browser persistence over stateless APIs, not an authenticated shared database. Export important input/configurations separately; avoid shared browsers with real guest data and clear site data when appropriate. A formal retention policy is still open in #85.

### API additions

- POST /v1/import/preview: accepts the existing base64 ImportRequest and returns ImportPreview (headers, automatic/current column mappings, sample rows, row issues and row count). Python exposes preview_registrations() for the same headless capability.
- GET /v1/rules/catalog: returns RuleCatalog with data-defined field metadata. Python exposes rule_catalog(). These records describe existing solver rule shapes; only the solver implements the semantics.

Both operations are documented in the checked-in OpenAPI YAML, still rendered with **Scalar** at /docs.

### UI verification

Core/API tests:

    python -m pip install -e ".[api,test]"
    python -m pytest -v -s

Browser DOM tests (Node.js 22 required **only for testing**):

    npm install
    npm run test:ui

Full real-browser golden E2E (also requires Chromium installed by Playwright):

    npx playwright install chromium
    npm run test:browser

The browser test launches the actual FastAPI server, uploads **60 two-person registrations (120 guests)**, imports two-floor/12-table layout data, sets chair capacities, creates hard and soft rules through the visual editor, calls the real CP-SAT solver, and visits all four plan views. It asserts zero hard violations and wheelchair-family propagation. The CI workflow runs Python 3.11/3.12 core tests plus DOM and Chromium browser tests; the golden browser E2E does not mock a solver.

### Form width and responsive layout

The guest-upload, header-mapping and validation flow is centred at a comfortable reading measure on wide screens; individual inputs and selects are capped rather than stretched across the workspace. Rules, reusable configuration templates, venue-file input and add-floor forms follow the same measure. The canvas and dense plan/table information may use additional workspace width. At mobile widths, form sections use the available viewport width without a horizontal page push; wide spreadsheet tables scroll inside their own container.

### Configuration template updates and rule types

Saving a named configuration template replaces its previously saved configuration (floors, tables, capacities and rules) when the name already exists, rather than silently retaining the old copy. The client shows “Updated configuration template” for replacements and “Saved configuration template” for new names. Templates are stored in the current browser; export JSON for a portable copy.

To add a consideration, first select its shape in the **Add a new consideration** form and then select **Add … rule**. Its type and fields come from the server's rule catalog. Every existing rule also has its own **Type of this existing rule** selector; changing it resets that rule's parameters, mode and weight to the new type's catalog defaults. It does not affect other rules.

### Print or export people and table lists

Version 2.0 separates **working views** from printing. On the **Seating plan** page, Table view, People list, People by floor, Table list, Per-table lists, Floor maps, and Table cards are interactive: select a whole party or a named member, expand its rules and solver explanations, and use in-view actions. List-like views offer search, floor filtering, and sorting; selecting a party remains shared when switching views. A split party retains its registered name with the seated-here/total fraction at every table. No guest is assigned to a numbered chair.

Choose **Print preview** separately to see the exact server-produced document pages before printing. Its **Document** menu offers People list (combined), People by floor, Table list (combined), Per-table pages, Floor maps PDF, and Table cards PDF. For the HTML formats, **Include written reasons** defaults off; the optional imported-field picker preserves human-readable headers. The **Print from preview** and download actions exist only in this preview, never in the working views. HTML downloads remain self-contained. PDF layouts preserve the existing per-floor and per-table pagination and printable card density options. When an updated plan is loaded, opening/reloading preview uses that plan's current assignments.

These formats are stateless views of the solved `Plan` supplied to the API. Imported registrations retain their machine-readable guest IDs and per-member names (including generated `(k/N)` names) in JSON, while human-facing lists, cards, floor maps, and plan explanations show the registration's `group_name` once per table portion: a whole party shows its full count (e.g. `Green Family — 7`), while a split party shows the members at that table over the total party size (e.g. `Green Family — 4/7` and `Green Family — 3/7`). For a party without individually named members, people lists show one row per table portion; for a named party, individual members appear once under its party heading. Existing plans without `group_name` retain a readable fallback. The reasons-on variant displays each recorded reason (escaped for safe HTML), and the default omits written reasons. The Plan has **table assignments but no individual chair / numbered seat field**; exports therefore show the recorded table rather than inventing seat numbers. Use `/v1/exports/json` for the lossless machine-readable Plan. An infeasible Plan cannot be printed as an assignment list.


### Couples and singles table priority

In **Venue map**, check **Priority for couples and singles (soft)** when adding
or editing a table. The setting is a first-class Boolean on each `Table`
(`small_group_priority`, default `false`), not a passive property tag. This table flag is metadata; **it only affects the optimizer when the matching small-group-priority rule instance is active**. In the legacy v1 scoring model, the active rule contributes one additional point per qualifying group of one or two assigned to a marked table; hard constraints remain binding. Larger groups may still occupy
marked tables. With the rule enabled, the legacy score breakdown reports `venue:small-group-priority`, and unmet preferences may appear among compromises. The flag is mirrored in each
table drawing so layout JSON and annotated SVG drafts can carry it, as do full
configuration JSON files and saved templates. Legacy layouts default to off.


### Composable global table-count rules

On **Rules**, select **Global table-count pattern**. The new rule starts with
an editable **lonely-last-seat** example, **off by default**: `groups_at_table == 1`
AND `empty_seats == 1`, effect **penalty**. Enable it to apply the rule,
adjust its positive weight, or edit or replace its comparisons and effect.

The same engine accepts other patterns without code changes. Use **Add comparison**
to combine up to eight comparisons with AND. Every comparison chooses one of
`groups_at_table`, `occupied_seats`, or `empty_seats`, a comparator (`==`,
`!=`, `<`, `<=`, `>`, `>=`) and a nonnegative integer value. The scope is
**global**: each table independently evaluates the same condition list, including
empty tables. Each matching table contributes exactly **+weight** for reward
or **−weight** for penalty to the objective. This adds to other weighted rules
but cannot violate any hard seating, table capacity or guest-group constraints.

The saved `Rule` has shape `global_pattern`, mode `soft`, weight, and
`parameters = {scope: "global", enabled: false|true, effect: "penalty"|"reward",
conditions: [{fact, op, value}, ...]}`. The default-off rule contributes zero.
The score breakdown records a signed point total per global rule; the plan's
`pattern_matches` gives table-specific facts and signed points even for empty
tables. Penalties appear as compromises, and populated-table matches also
appear in affected assignment reasons. The plan view shows per-table matches.

**Expressiveness boundary:** This deliberately small condition language
compares per-table group and chair counts and combines comparisons with AND.
It cannot express OR, negated subtrees, table-specific exceptions, guest attributes,
table tags, pair relationships, adjacency, or comparisons across different tables.
Those require future general primitives, not another hard-coded lonely-seat
branch. A dedicated *global pattern rule shape* is necessary because existing
rule shapes do not evaluate whole-plan per-table facts. Within that shape, the
lonely-seat example and other count patterns are entirely data-defined.


### Imported fields in printable lists

People, people-by-floor, table, and per-table lists display group sizes next to
identities. After solving, choose **Additional import columns** to include any
imported guest attribute key in the screen preview, printed output, and HTML
download. Existing columns remain the default. Group rows include all distinct
member values and explicitly show missing values. Solved plans retain guest
attributes for export without a second import. The HTML endpoints accept
repeated `fields` query parameters. All other printable and text exports also
include per-group sizes without inventing numbered seats.

### Sit-together requests and adjacent tables

The `pair` rule's **together** relationship still means the **same table**
when a single table is large enough for the entire transitive together-linked
party. Hard together rules enforce that placement; soft rules score it with
usual weights. Adjacency never earns a score as an ordinary alternative.

When a linked set of **distinct atomic groups** exceeds the capacity of every
single table, the engine can use a connected set of neighbouring table drawings
**on one floor**. The neighbour graph is derived from each drawing's nearest
other drawing by edge-to-edge distance; equidistant ties count and different
floors never connect. A connected cluster must contain only tables occupied by
the linked party (no empty intermediate table may bridge a gap). Hard requests
require the connected placement; soft together requests earn their original
weight only when it is achieved. Plan explanations distinguish same table,
nearby tables because no single table fits, and unachievable requests.

**Exceptional lone-group split:** if one imported group by itself exceeds
**every** table's capacity and is not part of a together-linked party, its
members may be distributed across a connected, same-floor set of adjacent
drawings. Each guest appears exactly once. The solver respects all hard rules,
including restrictions inherited by the group and whole-party pins. The
Plan records **one assignment per occupied table portion**, repeating the
original group ID while listing only the guests physically at that table.
Each portion's written reasons explain that the group split across the named
adjacent tables because no single table fits. JSON, table/people lists,
floor maps and table cards use the actual portions. Without an explicit manual instruction, this never permits a
convenience split when any one table has enough capacity.

An oversized lone group is **infeasible** when no permitted connected
same-floor table set can fit it; distant, disconnected or cross-floor
tables cannot be combined. Every other group remains atomic, and
together-linked clusters keep the separate linked-cluster fallback described
above. Without drawable geometry the engine cannot establish adjacency,
so it reports the oversized hard case as unachievable rather than guessing.

## v2.0 Topic B — Reassignment assistant (issue #54)

After optimizing, select a named party or any person in a working list,
table card, or floor map's party entries. Choose **Not here** or **Move to**.
The assistant accepts a table, floor, or zone, and an optional explicit
authorization to split the party. Click **Find feasible options**; nothing
changes until **Apply this option** is selected.

Options are generated and *re-checked by CP-SAT with exact guest placement
locks*. The assistant tries a direct free-seat move, a 1:1 exchange, several
smaller groups traded for one larger group, the reverse trade, a three-party
chain, opt-in split blocks, and a general re-optimization. It shows every
affected party by registered name, its before/after tables and per-table
fractions, the total score difference, and warnings listing every
finite-weight rule whose score drops. The preview includes a complete server
Plan. All views and the server-generated printable exports use that Plan
only after confirmation.

**Manual directions outrank *soft* preferences, never hard requirements.**
The original solver rules with mode `hard` (conceptual infinite weight)
remain compulsory, including pins, property/zone restrictions, and pair
relations. Physical chair capacities remain unconditional hard limits.
The system never offers an unchecked or overfilled seating option. If no
route can be confirmed, blockers include the competing hard-rule identifiers
when known and capacity constraints; a solver timeout is reported as
*unknown*, not falsely as impossible. Search is deliberately bounded to
eight distinct options and at most 28 candidate CP-SAT checks, followed by
a general constrained solve; this is not an exhaustive enumeration of all
possible permutations.

A confirmed direction is stored in the `Plan.manual_instructions` and the
browser session, and transmitted as `Problem.manual_instructions` on every
subsequent **Optimize seating**. The **Active manual directions** panel
shows them and offers **Remove direction**, which re-solves with the
remaining directions. Opening **Print preview** always fetches a fresh
server render of the currently accepted plan. Legacy sessions without
directions remain compatible.

### Headless endpoints and inputs

- `POST /v1/reassign/options` accepts `{problem, plan, instruction}`
  and returns `{status, options, blockers}` as specified in the checked-in
  OpenAPI document. Each option carries its full validated `plan`,
  `movements`, `score_delta`, `soft_rule_warnings`, `kind`, and `id`.
- `ManualInstruction` includes a stable `id`, `group_id`,
  `action: not_here|move_to`, `place_type: table|floor|zone`,
  `place_id`, and `allow_split`. Directions are hard CP-SAT assumptions;
  removing one means submitting a new Problem without that direction.
- `Problem.locked_guest_tables` and `splittable_groups` provide internal
  exact-option verification and optional split permission. They are not
  individual chair assignments or seat numbering. A person can belong to
  only one table in the resulting plan; a split party receives several
  table-level portions.

No instance deployment, merge, or schema migration is necessary for this
stateless API extension.
