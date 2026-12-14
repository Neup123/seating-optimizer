# UX regression and delivery plan

## Gate
Run `npm ci`, install Python package with API/test extras, and install Chromium using `npx playwright install chromium`. Run `npm run test:quick` before each UX change is considered ready. This combines existing jsdom tests with small real FastAPI/Chromium journeys tagged @quick. The full Python and browser suites remain required before integration. CI must include the exact head; a prior green run is not acceptance.

Coverage: CSV mapping and import, floor/table creation and capacity autosave, rule creation, real solve and assignment invariants, list selection/search, map and printable list, JSON export, persisted configuration, mobile/desktop navigation, overflow and keyboard focus. Existing DOM cases cover error/retry, stale plan, reset confirmation, rules and reassignment. The quick gate excludes the 120-guest performance fixture, complex solver correctness, PDF visual review, prototype acceptance and live deployment. Run full suites for those; inspect screenshots for aesthetic defects.

## Delivery order
1. Establish and time the quick gate without changing product behavior.
2. Appearance: audit real screenshots and fix shared layout, alignment, density and contrast in independent small blocks. Keep behavior unchanged.
3. Interaction: verify import, venue, rules, solve, selection, print and persistence. Work on existing venue-editor draft separately; no new product semantics without review.
4. Full acceptance: exact-head CI, live deployed check, screenshot review and remaining findings ledger.

Screenshots are synthetic, generated from the running app and retained as CI artifacts. No guest-bearing production records.

## Import replacement contract

The accepted guest list and its mapping are distinct from the pending replacement preview. This is a draft boundary, not a second solver state. The browser remains the single writer; the API import result is authoritative.

| Current situation | Operator action | Next situation and side effects |
| --- | --- | --- |
| No draft or an existing draft | Select a readable spreadsheet | Replacement preview is pending. Keep the accepted guest list, accepted column labels and seating plan. |
| Pending preview | Edit or validate mapping | Update draft mapping and diagnostics only. |
| Pending preview | Import returns errors or request fails | Keep accepted guest list, accepted mapping and seating plan. Show the actionable error; do not silently import a partial list. |
| Pending preview | Import succeeds | Replace accepted guests and mapping together; discard source bytes; invalidate the previous seating plan. |
| Pending preview, source unavailable after reload | Reopen screen | Keep preview metadata read-only and show the requirement to choose the spreadsheet again. |
| Any situation | Explicit confirmed new session or privacy erase | Reset the session according to existing reset/privacy contract. |

A pending replacement is visibly identified on every screen while an accepted guest list remains active. Existing sessions without the accepted mapping field fall back to their last saved mapping until the first new preview. The accepted mapping is used for print-column labels, never an unapplied draft. No solver changes or API schema changes.
