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
