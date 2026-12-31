import { test, expect } from "@playwright/test";
test.use({deviceScaleFactor: 2});

const shot = (page, info, label) => page.screenshot({
  path: info.outputPath(label + ".png"), fullPage: true
});

async function addRule(page, engine, mechanism) {
  await page.locator("#new-rule-engine").selectOption(engine);
  await page.locator("#new-rule-mechanism").selectOption(mechanism);
  await page.locator("#add-rule").click();
}

async function setup(page) {
  page.setDefaultTimeout(10000);
  await page.goto("/");
  await page.locator("#guest-file").setInputFiles({
    name: "rule-lab.csv", mimeType: "text/csv",
    buffer: Buffer.from("Guest Name,Party Size,Language\nAlice,1,English\nBob,1,Greek\nCara,1,English\nDan,1,Greek\n")
  });
  await page.locator("#preview-mapping").click();
  await expect(page.locator("#notice")).toContainText("Preview confirmed.");
  await page.locator("#import-guests").click();
  await expect(page.locator("#notice")).toContainText("Imported 4 guests");
  await page.locator("#nav-map").click();
  await page.locator('#floor-form input[name="name"]').fill("Hall");
  await page.locator("#add-floor").click();
  if (page.viewportSize().width < 700) await page.locator("#venue-mobile-tables").click();
  for (const id of ["T1", "T2"]) {
    await page.locator("#new-table-id").fill(id);
    await page.locator("#new-table-capacity").fill("2");
    await page.locator("#add-table").click();
    await expect(page.locator('[data-table-id="' + id + '"]')).toHaveCount(2);
  }
  if (!(await page.locator("#validate-layout").isVisible())) await page.locator("#venue-mobile-map").click();
  await page.locator("#validate-layout").click();
  await expect(page.locator("#notice")).toContainText("Venue layout validated");
  await page.locator("#nav-rules").click();
}

async function optimize(page) {
  const request = page.waitForResponse(r => r.url().endsWith("/v2/solve") &&
    r.request().method() === "POST");
  await page.locator("#optimize-rules").click();
  const response = await request;
  expect(response.status()).toBe(200);
  const plan = await response.json();
  expect(plan.status).toBe("optimal");
  expect(plan.assignments.flatMap(a => a.guest_ids)).toHaveLength(4);
  expect(plan.not_seated).toEqual([]);
  expect(plan.unseated_reasons).toEqual([]);
  await expect(page.locator(".working-table-section").first()).toBeVisible();
  return { plan, submitted: JSON.parse(response.request().postData()) };
}
function together(plan, a, b) {
  const table = name => plan.assignments.find(row => row.guest_names?.includes(name))?.table_id;
  expect(table(a)).toBeTruthy();
  expect(table(b)).toBeTruthy();
  return table(a) === table(b);
}
async function pair(page, index, left, right, weight) {
  await addRule(page, "inter", "pair_relation");
  await page.getByLabel("First family", {exact: true}).selectOption({label: left});
  await page.getByLabel("Second family", {exact: true}).selectOption({label: right});
  await page.locator("#rule-weight-" + index).selectOption(String(weight));
  await page.locator("#rule-enabled-" + index).check();
}

test("a newly created rule stays inactive across reload and is not scored before explicit enablement", async ({page},info) => {
  await page.setViewportSize({width:1600,height:1000});
  await setup(page);
  await addRule(page,"inter","pair_relation");
  await expect(page.locator("#rule-enabled-0")).not.toBeChecked();
  await expect(page.locator(".rules-list .pill")).toHaveText("0 active · 1 inactive");
  await expect(page.locator("#notice")).toContainText("Added inactive draft:");
  await shot(page,info,"00-new-rule-inactive");
  await page.reload();
  await page.locator("#nav-rules").click();
  await expect(page.locator("#rule-enabled-0")).not.toBeChecked();
  const draft = await optimize(page);
  expect(draft.submitted.rules).toHaveLength(1);
  expect(draft.submitted.rules[0].enabled).toBe(false);
  expect(draft.plan.score_breakdown).toEqual([]);
  await page.locator("#nav-rules").click();
  const expander=page.locator(".expand-rule").first();
  if (await expander.getAttribute("aria-expanded")!=="true") await expander.click();
  await page.getByLabel("First family",{exact:true}).selectOption({label:"Alice"});
  await page.getByLabel("Second family",{exact:true}).selectOption({label:"Bob"});
  await page.locator("#rule-enabled-0").check();
  await expect(page.locator(".rules-list .pill")).toHaveText("1 active · 0 inactive");
  await expect(page.locator("#notice")).toHaveText("Enabled Place two families together / apart.");
  const active = await optimize(page);
  expect(active.submitted.rules[0].enabled).toBe(true);
  expect(active.plan.score_breakdown.map(r=>r.points)).toEqual([5]);
});

test("authored rules compete, changing a weight changes real seating without selecting exclusions", async ({page}, info) => {
  await page.setViewportSize({width:1600,height:1000});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await setup(page);
  await expect(page.locator(".rule-accordion")).toHaveCount(0);
  await pair(page,0,"Alice","Bob",25);
  // The second rule uses a criterion rather than another named together
  // rule, which may legitimately form an oversized adjacent-table cluster.
  await addRule(page,"inter","criterion_pairs");
  await page.locator("#criterion-field").selectOption("language");
  await page.locator("#criterion-value").selectOption("null");
  await page.locator("#rule-enabled-1").check();
  await expect(page.locator("#notice")).toHaveText("Enabled Connect matching people.");
  await expect(page.locator(".rules-list .pill")).toHaveText("2 active · 0 inactive");
  await shot(page,info,"01-author-rules");
  const first = await optimize(page);
  expect(first.submitted.rules).toHaveLength(2);
  expect(together(first.plan,"Alice","Bob")).toBe(true);
  expect(together(first.plan,"Alice","Cara")).toBe(false);
  expect(first.plan.score_breakdown.map(r=>r.points).sort((a,b)=>a-b)).toEqual([0,25]);
  await shot(page,info,"02-first-seating");
  await page.locator("#nav-rules").click();
  await expect(page.locator(".rule-result-points")).toHaveCount(2);
  await shot(page,info,"03-rule-effects");

  const firstRow = page.locator(".rule-accordion").first();
  const expanded = firstRow.locator(".expand-rule");
  if (await expanded.getAttribute("aria-expanded") !== "true") await expanded.click();
  await page.locator("#rule-weight-0").selectOption("1");
  const second = await optimize(page);
  expect(together(second.plan,"Alice","Bob")).toBe(false);
  expect(together(second.plan,"Alice","Cara")).toBe(true);
  expect(second.plan.score_breakdown.map(r=>r.points).sort((a,b)=>a-b)).toEqual([0,10]);
  await shot(page,info,"04-revised-seating");

  await page.reload();
  await page.locator("#nav-rules").click();
  await expect(page.locator(".rule-accordion")).toHaveCount(2);
  const saved = page.locator(".rule-accordion").first();
  if (await saved.locator(".expand-rule").getAttribute("aria-expanded") !== "true")
    await saved.locator(".expand-rule").click();
  await expect(page.locator("#rule-weight-0")).toHaveValue("1");
  expect(errors).toEqual([]);
});

test("mobile rule editor supports explicit composing and prioritizing without horizontal overflow", async ({page},info) => {
  await page.setViewportSize({width:390,height:844});
  await setup(page);
  await pair(page,0,"Alice","Bob",25);
  await addRule(page,"table","table_pattern");
  await expect(page.locator("#rule-enabled-1")).not.toBeChecked();
  await expect(page.locator(".rules-list .pill")).toHaveText("1 active · 1 inactive");
  await expect(page.locator("#notice")).toContainText("Added inactive draft: Table occupancy pattern.");
  await expect(page.locator("#new-rule-engine")).toHaveValue("table");
  await expect(page.locator("#new-rule-engine option:checked")).toHaveText("Table composition");
  await expect(page.locator("#new-rule-mechanism")).toHaveValue("table_pattern");
  await expect(page.locator(".rule-accordion").nth(1).locator(".badge")).toHaveText("Table composition");
  await shot(page,info,"05-mobile-new-rule-inactive");
  await page.getByRole("button",{name:"Add table condition"}).click();
  await expect(page.getByText("Table fact",{exact:true})).toHaveCount(2);
  await page.locator("#rule-weight-1").selectOption("5");
  await page.locator("#rule-enabled-1").check();
  await expect(page.locator("#notice")).toHaveText("Enabled Table occupancy pattern.");
  await expect(page.locator(".rules-list .pill")).toHaveText("2 active · 0 inactive");
  await expect(page.locator(".rule-accordion")).toHaveCount(2);
  const fit = await page.evaluate(() => ({
    actual: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth
  }));
  expect(fit.actual).toBeLessThanOrEqual(fit.viewport + 2);
  await shot(page,info,"05-mobile-composition");
  await page.reload();
  await page.locator("#nav-rules").click();
  await expect(page.locator("#new-rule-engine")).toHaveValue("table");
  await expect(page.locator("#new-rule-mechanism")).toHaveValue("table_pattern");
  const result = await optimize(page);
  expect(result.submitted.rules[1].engine).toBe("inter");
  expect(result.submitted.rules[1].mechanism).toBe("table_pattern");
  expect(result.submitted.rules[1].conditions).toHaveLength(2);
  await shot(page,info,"06-mobile-plan");
});

test("criterion polarity is authored per rule and changes actual scoring", async ({page},info) => {
  await page.setViewportSize({width:1600,height:1000});
  await setup(page);
  await addRule(page,"inter","criterion_pairs");
  await page.locator("#criterion-field").selectOption("language");
  await page.locator("#criterion-value").selectOption("null");
  await page.locator("#rule-polarity-0").selectOption("reward");
  await page.locator("#rule-enabled-0").check();
  const rewarded = await optimize(page);
  expect(together(rewarded.plan,"Alice","Cara")).toBe(true);
  expect(rewarded.plan.score_breakdown.map(r=>r.points)).toEqual([10]);

  await page.locator("#nav-rules").click();
  const first = page.locator(".rule-accordion").first();
  if (await first.locator(".expand-rule").getAttribute("aria-expanded") !== "true")
    await first.locator(".expand-rule").click();
  await page.locator("#rule-polarity-0").selectOption("penalty");
  const penalized = await optimize(page);
  expect(together(penalized.plan,"Alice","Cara")).toBe(true);
  expect(penalized.plan.score_breakdown.map(r=>r.points)).toEqual([0]);

  await page.locator("#nav-rules").click();
  if (await first.locator(".expand-rule").getAttribute("aria-expanded") !== "true")
    await first.locator(".expand-rule").click();
  await page.locator("#duplicate-rule-0").click();
  await expect(page.locator(".rule-accordion")).toHaveCount(2);
  await expect(page.locator("#rule-enabled-1")).not.toBeChecked();
  await expect(page.locator("#rule-polarity-1")).toHaveValue("penalty");
  await expect(page.locator("#criterion-value")).toHaveValue("null");
  await shot(page,info,"07-criterion-copy");
});
