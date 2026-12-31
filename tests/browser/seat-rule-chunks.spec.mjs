import { test, expect } from "@playwright/test";
import { openAppearance, openChunk, openRule, ruleCard } from "./rule-editor-helpers.mjs";

const SESSION = "seating-optimizer:session:v2";
const DESKTOP = { width: 1600, height: 1000 };
const REVIEW_MOBILE = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 667 };
test.use({ viewport: DESKTOP, deviceScaleFactor: 2, hasTouch: true });

const families = [
  ["alder", "Alder family", "Quiet, Aisle"],
  ["birch", "Birch family", "Aisle"],
  ["cedar", "Cedar family", "Quiet"],
  ["dune", "Dune family", "Near exit"],
];
const seeded = (n, name, engine, mechanism, extra = {}) => ({
  id: "rule-" + n, name, engine, mechanism, enabled: false,
  mode: "soft", polarity: "penalty", weight: 5, description: "",
  ...extra,
});
const initial = [
  seeded(1, "Group by language", "inter", "criterion_pairs", {
    polarity: "reward", weight: 25, enabled: true,
    criterion: { subject: "guest", field: "language", op: "==", value: null },
  }),
  seeded(2, "Keep Alder and Cedar together", "inter", "pair_relation", {
    targets: ["alder", "cedar"], relation: "together", polarity: "reward",
  }),
  seeded(3, "Quiet floor for Alder", "venue", "property_need", {
    mode: "hard", polarity: null, weight: null, description: "Start with the quieter floor.",
    criterion: { subject: "guest", field: "party", op: "==", value: "alder" },
    property_scope: "floor", property_match: "present", property: "Quiet",
  }),
  seeded(4, "Keep families together", "intra", "split_term", { enabled: true }),
  seeded(5, "Limit empty chairs", "venue", "holes_term", { enabled: true, weight: 1 }),
  seeded(6, "Keep Birch on an aisle", "venue", "property_need", {
    criterion: { subject: "guest", field: "party", op: "==", value: "birch" },
    property_scope: "table", property_match: "present", property: "Aisle",
  }),
  seeded(7, "Reward a quieter place for Cedar", "venue", "property_fit", {
    criterion: { subject: "guest", field: "party", op: "==", value: "cedar" },
    property_scope: "floor", property_match: "present", property: "Quiet",
    weight: 5, polarity: "reward", enabled: true,
  }),
  seeded(8, "Dune at the exit table", "venue", "locked_assignment", {
    mode: "hard", polarity: null, weight: null, target: "dune", table: "T2",
  }),
];

// This synthetic old saved-session fixture exercises the real restore path.
// It contains no production roster or evaluated plan; unrelated solver
// behavior is still exercised by the existing import/solve/export scenarios.
async function seed(page) {
  await page.addInitScript(({key, families, initial}) => {
    if (localStorage.getItem(key)) return;
    const guests = families.flatMap(([group_id, group_name, needs], i) => [1, 2].map(n => ({
      id: group_id + "-" + n, group_id, group_name, name: group_name.replace(" family", "") + " " + n,
      requires_chair: true, attributes: { needs, language: i % 2 ? "Greek" : "English" },
    })));
    const zones = [{ id: "ground", name: "Garden Hall", properties: ["Quiet"] },
      { id: "upper", name: "Terrace", properties: ["Open air"] }];
    const tables = [{ id: "T1", name: "Aisle table", zone_id: "ground", capacity: 4, properties: ["Aisle"] },
      { id: "T2", name: "Exit table", zone_id: "upper", capacity: 4, properties: ["Near exit"] }];
    const floors = zones.map((zone, i) => ({
      zone_id: zone.id, width: 600, height: 450, properties: zone.properties,
      tables: [{ table_id: tables[i].id, x: 25, y: 25, width: 90, height: 60, shape: "rectangle",
        properties: tables[i].properties }],
    }));
    localStorage.setItem(key, JSON.stringify({
      version: 2, saved_at: Date.now(),
      data: { screen: "rules", guests, zones, tables, layout: { floors },
        rules: initial, nextRule: initial.length + 1, expandedRuleId: "rule-3" },
    }));
  }, {key: SESSION, families, initial});
  await page.goto("/");
  await expect(page.locator("#nav-rules")).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".rule-accordion")).toHaveCount(initial.length);
}

const storedRules = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)).data.rules, SESSION);
const preview = card => card.locator(".rule-accordion-head .rule-summary");
const toggle = (card, chunk) => card.locator(`button[data-rule-chunk="${chunk}"]`);
const chunkTitles = /Who|Where|Strength/;
async function context(card, chunk) {
  await expect(preview(card)).toBeVisible();
  await expect(preview(card)).toHaveText(/\S/);
  const buttons = card.locator("button[data-rule-chunk]");
  await expect(buttons).toHaveCount(3);
  for (const kind of ["who", "where", "strength"]) {
    const button = toggle(card, kind);
    await expect(button).toBeVisible();
    await expect(button).toHaveText(chunkTitles);
    await expect(button.locator(".rule-chunk-summary")).toHaveText(/\S/);
    await expect(button).toHaveAttribute("aria-expanded", String(kind === chunk));
    const controlled = card.locator("[id=" + JSON.stringify(await button.getAttribute("aria-controls")) + "]");
    if (kind === chunk) await expect(controlled).toBeVisible();
    else await expect(controlled).toBeHidden();
  }
  await expect(card.locator(".rule-chunk-panel:visible")).toHaveCount(1);
}

async function shot(page, info, label) {
  expect(await page.evaluate(() => devicePixelRatio)).toBe(2);
  const png = await page.screenshot({
    path: info.outputPath(label + ".png"), fullPage: true, scale: "device", animations: "disabled",
  });
  const viewport = page.viewportSize();
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(png.readUInt32BE(16)).toBe(viewport.width * 2);
  expect(png.readUInt32BE(16)).toBeGreaterThanOrEqual(1600);
  expect(png.readUInt32BE(20)).toBeGreaterThanOrEqual(viewport.height * 2);
}

function noOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
}

test("rules stay in place with a live sentence and one editable chunk, including a real narrow phone", async ({page}, info) => {
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await seed(page);
  const originalURL = page.url();
  const originalNavigationCount = await page.evaluate(() => {
    // Watch actual workflow mounts too; this app is an SPA, so an unchanged
    // URL alone cannot establish that an edit never visits another screen.
    const active = ".nav [aria-current=page]";
    window.__ruleChunkScreens = [document.querySelector(active).id];
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        const screen = node.matches(active) ? node : node.querySelector(active);
        if (screen) window.__ruleChunkScreens.push(screen.id);
      }
    }).observe(document.querySelector("#app"), {childList:true, subtree:true});
    return performance.getEntriesByType("navigation").length;
  });
  await expect(page.locator(".rule-accordion-body")).toHaveCount(0, "old saved expansion is transient UI, not policy");
  await expect(page.locator(".expand-rule[aria-expanded=true]")).toHaveCount(0);
  await expect(page.locator(".rule-accordion-head .rule-summary")).toHaveCount(initial.length);
  await expect(ruleCard(page,0).locator(".rule-weight-label")).toContainText("+25");
  await expect(ruleCard(page,4).locator(".rule-weight-label")).toContainText(/[-−]1/);
  await expect(ruleCard(page,0).locator("#rule-enabled-0")).toBeChecked();
  const originalRules = await storedRules(page);
  expect(originalRules).toEqual(initial);
  await shot(page, info, "01-collapsed-list");

  const index = 2;
  const card = await openChunk(page,index,"who");
  const edit = card.locator(".expand-rule");
  const anchor = preview(card);
  await context(card, "who");
  await expect(anchor).toContainText(/Alder family.*must sit.*floor.*Quiet/i);
  await expect(card.locator(".rule-match-count")).toContainText(/1 matching floor/i);
  await expect(page.locator("#rule-enabled-2")).not.toBeChecked();
  // Merely opening or switching chunks must not mutate saved policy.
  await openChunk(page,index,"where");
  await openChunk(page,index,"who");
  expect(await storedRules(page)).toEqual(originalRules);
  await page.locator("#criterion-party").selectOption("birch");
  await expect(anchor).toContainText(/Birch family.*must sit.*floor.*Quiet/i);
  await context(card, "who");
  await shot(page, info, "02-edit-who");

  await openChunk(page,index,"where");
  await context(card, "where");
  await page.locator("#rule-property-match").selectOption("absent");
  await expect(anchor).toContainText(/Birch family.*floors without Quiet/i);
  await expect(card.locator(".rule-match-count")).toContainText(/1 matching floor/i);
  await expect(toggle(card,"who").locator(".rule-chunk-summary")).toContainText(/Birch/i);
  await shot(page, info, "03-edit-where");

  await openChunk(page,index,"strength");
  await context(card, "strength");
  expect(await card.locator("details.rule-appearance").evaluate(node => node.open)).toBe(false);
  await expect(page.locator("#rule-description-2")).toBeHidden();
  await page.locator("#rule-mode-2").selectOption("soft");
  await page.locator("#rule-weight-2").selectOption("25");
  await expect(anchor).toContainText(/Birch family should sit on floors without Quiet to avoid a penalty/i);
  await expect(card.locator(".rule-weight-label")).toContainText(/[-−]25/);
  await shot(page, info, "04-edit-strength");

  // DSF 2 evidence at 800 CSS px exercises mobile CSS while remaining
  // 1600px wide. Separately exercise an actual 390px phone-size viewport.
  await page.setViewportSize(REVIEW_MOBILE);
  await openChunk(page,index,"where");
  await context(card, "where");
  expect(await noOverflow(page)).toBe(true);
  await shot(page, info, "05-mobile-edit");

  // Start one complete open/scroll/Done cycle at a real phone width.
  // The return point is where the operator opened the card, not where
  // they last happened to scroll inside its editor.
  await edit.click();
  await page.setViewportSize(PHONE);
  expect(await noOverflow(page)).toBe(true);
  await card.evaluate(node => {
    const y = node.getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, Math.max(0, y - 100));
  });
  const closeOrigin = await page.evaluate(() => scrollY);
  await openChunk(page,index,"where");
  await context(card, "where");
  for (const hitTarget of [toggle(card,"where"), edit, card.locator(".rule-switch")]) {
    const touchBox = await hitTarget.boundingBox();
    expect(touchBox.height).toBeGreaterThanOrEqual(44);
    expect(touchBox.width).toBeGreaterThanOrEqual(44);
  }
  await expect(card.locator(".rule-accordion-head")).toHaveCSS("position","sticky");
  const cardTop = await card.evaluate(node => {
    const y = node.getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, y + 100);
    return y;
  });
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(cardTop + 40);
  await expect.poll(() => card.locator(".rule-accordion-head").evaluate(node =>
    Math.abs(node.getBoundingClientRect().top)
  )).toBeLessThanOrEqual(2);
  await expect.poll(() => anchor.evaluate(node => {
    const {top, bottom} = node.getBoundingClientRect();
    return top >= -1 && bottom <= innerHeight;
  })).toBe(true);
  await expect(edit).toBeInViewport();
  await edit.tap();
  await expect(edit).toHaveAttribute("aria-expanded","false");
  await expect(edit).toBeFocused();
  await expect.poll(async () => Math.abs((await page.evaluate(() => scrollY)) - closeOrigin)).toBeLessThanOrEqual(2);
  await edit.press("Enter");
  await expect(edit).toHaveAttribute("aria-expanded","true");
  await openAppearance(page,index);
  const description = "Keep the family away from quiet floors when feasible.";
  await page.locator("#rule-description-2").fill(description);
  // No Tab, blur(), double click or fallback: clicking a different chunk
  // must commit the edited field AND act on that one click.
  await toggle(card,"who").click();
  await context(card, "who");
  expect((await storedRules(page))[index].description).toBe(description);
  await openAppearance(page,index);
  const revised = "Prefer a lively floor for Birch if the plan allows.";
  await page.locator("#rule-description-2").fill(revised);
  await edit.click();
  await expect(edit).toHaveAttribute("aria-expanded","false");
  await expect(edit).toBeFocused();
  expect((await storedRules(page))[index].description).toBe(revised);
  await openRule(page,index);
  await toggle(card,"who").press("Escape");
  await expect(edit).toHaveAttribute("aria-expanded","false");
  await expect(edit).toBeFocused();

  expect(page.url()).toBe(originalURL);
  expect(await page.evaluate(() => performance.getEntriesByType("navigation").length)).toBe(originalNavigationCount);
  expect(await page.evaluate(() => [...new Set(window.__ruleChunkScreens)])).toEqual(["nav-rules"]);
  await expect(page.locator("#nav-rules")).toHaveAttribute("aria-current", "page");
  const actual = await storedRules(page);
  expect(actual.map(r => [r.id, r.enabled])).toEqual(originalRules.map(r => [r.id, r.enabled]));
  expect(actual.filter((_, n) => n !== index)).toEqual(originalRules.filter((_, n) => n !== index));
  expect(actual[index]).toMatchObject({
    enabled: false, mode: "soft", weight: 25, property_match: "absent", description: revised,
    criterion: { subject: "guest", field: "party", op: "==", value: "birch" },
  });
  expect(pageErrors).toEqual([]);
});

test("all 27 recipe choices remain available; creating opens a single inactive draft beside the picker", async ({page}, info) => {
  await seed(page);
  const originalURL = page.url();
  const originalRules = await storedRules(page);
  const result = await page.request.get("/v2/rules/catalog");
  expect(result.ok()).toBe(true);
  const catalog = await result.json();
  const count = catalog.reduce((sum, item) => sum + (item.presets?.length || 0), 0);
  expect(count).toBe(27);
  let browserCount = 0;
  for (const spec of catalog) {
    const engine = spec.mechanism === "table_pattern" ? "table" : spec.engine;
    await page.locator("#new-rule-engine").selectOption(engine);
    await page.locator("#new-rule-mechanism").selectOption(spec.mechanism);
    const options = await page.locator("#new-rule-preset option").evaluateAll(items =>
      items.filter(option => option.value).map(option => [option.value, option.textContent])
    );
    expect(options).toEqual((spec.presets || []).map(example => [example.id, example.label]));
    browserCount += options.length;
  }
  expect(browserCount).toBe(27);
  await page.locator("#new-rule-engine").selectOption("venue");
  await page.locator("#new-rule-mechanism").selectOption("property_need");
  await page.locator("#new-rule-preset").selectOption("required-floor-match");
  expect(await storedRules(page)).toEqual(originalRules);
  await page.locator("#add-rule").click();
  const index = initial.length;
  const draft = ruleCard(page,index);
  await expect(draft.locator(".expand-rule")).toHaveAttribute("aria-expanded","true");
  await expect(draft.locator(".expand-rule")).toBeFocused();
  await expect(page.locator(".rule-accordion-body:visible")).toHaveCount(1);
  await expect(draft.locator("#rule-enabled-" + index)).not.toBeChecked();
  await context(draft,"who");
  await expect(page.locator("#criterion-value")).toHaveValue("null");
  const picker = page.locator("#add-rule");
  await expect(picker).toBeVisible();
  const bounds = await draft.boundingBox();
  const pickerBounds = await picker.boundingBox();
  expect(Math.abs(bounds.y - pickerBounds.y)).toBeLessThan(260);
  expect(page.url()).toBe(originalURL);
  await expect(page.locator("#nav-rules")).toHaveAttribute("aria-current","page");
  const after = await storedRules(page);
  expect(after.slice(0,index)).toEqual(originalRules);
  expect(after[index]).toMatchObject({
    enabled: false, engine: "venue", mechanism: "property_need", mode: "hard",
    property_scope: "floor", property_match: "present",
    criterion: {subject: "family", field: "", op: "==", value: null},
  });
  await shot(page, info, "06-create-inline");
});
