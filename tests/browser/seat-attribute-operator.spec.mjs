import { test, expect } from "@playwright/test";
import { openAppearance, openChunk, ruleCard } from "./rule-editor-helpers.mjs";
import { readFile } from "node:fs/promises";

// Same uncropped human-review standard as #140: 1600 CSS px, DSF=2.
test.use({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2, actionTimeout: 15000 });
const id = (page, name) => page.locator("#" + name);
const GARDEN = "Garden Hall";
const TERRACE = "Terrace";
const QUIET = "Quiet";
const AISLE = "Aisle";
const NEEDS = "needs";

async function screenshot(page, info, name) {
  expect(await page.evaluate(() => window.devicePixelRatio)).toBe(2);
  const bytes = await page.screenshot({
    path: info.outputPath(name + ".png"), fullPage: true, scale: "device", animations: "disabled",
  });
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(bytes.readUInt32BE(16)).toBe(3200);
  expect(bytes.readUInt32BE(20)).toBeGreaterThanOrEqual(2000);
}

async function addTag(page, prefix, value) {
  await id(page, prefix + "-tag").fill(value);
  await id(page, prefix + "-add").click();
  await expect(id(page, prefix)).toHaveValue(new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
}

async function addFloor(page, info, name, property, capture = false) {
  const form = id(page, "floor-form");
  await form.locator('input[name="name"]').fill(name);
  await form.locator('input[name="width"]').fill("540");
  await form.locator('input[name="height"]').fill("400");
  if (capture) expect(await id(page, "new-floor-properties-tag").evaluate(
    input => [...input.list.options].map(option => option.value.toLowerCase()),
  )).toContain(property.toLowerCase()); // vocabulary from the imported people
  await addTag(page, "new-floor-properties", property);
  if (capture) await screenshot(page, info, "01-floor-custom-attributes");
  await id(page, "add-floor").click();
  await expect(id(page, "floor-select").locator("option:checked")).toHaveText(name);
  await expect(id(page, "floor-properties")).toHaveValue(new RegExp(property, "i"));
}

async function addTable(page, info, name, property, accessible = false, capture = false) {
  await id(page, "new-table-id").fill(name);
  await id(page, "new-table-capacity").fill("4");
  if (accessible) {
    await expect(id(page, "new-table-properties-accessible")).toBeVisible();
    await expect(id(page, "new-table-properties-accessible").locator("..")).toContainText("Accessible");
    await id(page, "new-table-properties-accessible").check();
  }
  await addTag(page, "new-table-properties", property);
  if (capture) await screenshot(page, info, "02-table-custom-attributes");
  await id(page, "add-table").click();
  await expect(page.locator('#map-editor-svg [data-table-id="' + name + '"]')).toBeVisible();
}

async function openTemplates(page) {
  const drawer = page.locator(".template-drawer");
  if (!(await drawer.evaluate(node => node.open))) await id(page, "template-toggle").click();
  await expect(id(page, "template-name")).toBeVisible();
}

async function downloadJSON(page, button) {
  const download = page.waitForEvent("download", {timeout: 15000});
  await id(page, button).click();
  const file = await download;
  const bytes = await readFile(await file.path());
  return { bytes, json: JSON.parse(bytes.toString("utf8")) };
}

function assertVenue(zones, tables, layout) {
  expect(zones.find(z => z.name === GARDEN).properties).toEqual(expect.arrayContaining([QUIET, "Shelter"]));
  expect(zones.find(z => z.name === TERRACE).properties).toContain("Active");
  const garden = zones.find(z => z.name === GARDEN);
  expect(layout.floors.find(f => f.zone_id === garden.id).properties).toEqual(garden.properties);
  const table = tables.find(t => t.id === "T1");
  expect(table.properties).toEqual(expect.arrayContaining([AISLE, "Near exit"]));
  expect(table.properties.map(p => p.toLowerCase())).toContain("accessible");
  expect(layout.floors.find(f => f.zone_id === garden.id).tables.find(t => t.table_id === "T1").properties).toEqual(table.properties);
}

async function nameRule(page, index, name) {
  const input = (await openAppearance(page,index)).locator(".rule-accordion-body").getByLabel("Name", { exact: true });
  await input.fill(name);
  await input.blur();
}

async function propertyRule(page, index, {
  fieldValue, scope, match, property, name, exerciseCustom = false,
  mechanism = "property_need", mode = "hard", weight = 5,
}) {
  await id(page, "new-rule-engine").selectOption("venue");
  await id(page, "new-rule-mechanism").selectOption(mechanism);
  if (index === 0) {
    await expect(page.locator(".rule-accordion")).toHaveCount(0);
    await id(page, "new-rule-preset").selectOption("required-floor-match");
    await expect(page.locator(".rule-accordion")).toHaveCount(0); // choosing an example alone creates nothing
  }
  await id(page, "add-rule").click();
  await expect(id(page, "rule-enabled-" + index)).not.toBeChecked();
  await openChunk(page,index,"who");
  await id(page, "criterion-field").selectOption("any_tag(" + NEEDS + ")");
  await id(page, "criterion-value").selectOption(JSON.stringify(fieldValue));
  await openChunk(page,index,"strength");
  await id(page, "rule-mode-" + index).selectOption(mode);
  if (mode === "soft") await id(page, "rule-weight-" + index).selectOption(String(weight));
  await openChunk(page,index,"where");
  await id(page, "rule-property-scope").selectOption(scope);
  await id(page, "rule-property-match").selectOption(match);

  // The actual known option is selectable, while the adjacent editable
  // combobox can explicitly introduce a new tag without a code change.
  const custom = id(page, "rule-property-custom");
  await expect(custom).toBeVisible();
  expect(await custom.evaluate(input => [...input.list.options].map(option => option.value))).toContain(property);
  if (exerciseCustom) {
    await custom.fill("Uninstalled demonstration tag");
    await custom.blur();
    await expect(id(page, "rule-property")).toHaveValue("Uninstalled demonstration tag");
    await expect(id(page, "rule-enabled-" + index)).not.toBeChecked();
  }
  await id(page, "rule-property").selectOption(property);
  await expect(id(page, "rule-property")).toHaveValue(property);
  await expect(id(page, "rule-property-match").locator("option:checked")).toHaveText(
    match === "present" ? /match|present|has|require/i : /conflict|absent|avoid|must not|not have/i,
  );
  await nameRule(page,index,name);
  await id(page, "rule-enabled-" + index).check();
  await expect(id(page, "rule-enabled-" + index)).toBeChecked();
  const card = page.locator(".rule-accordion").filter({hasText:name});
  await expect(card).toHaveAttribute("data-rule-color", scope);
  await expect(card).toHaveAttribute("data-rule-icon", match === "absent" ? "avoid" : scope);
}

test("operator review: reusable floor/table and family comma attributes through real solve and exports", async ({ page }, info) => {
  test.setTimeout(150000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/");
  const csv = [
    "Guest Name,Party Size,Family ID,Family Name,Needs",
    'Alder One,1,a,Alder," Quiet, quiet, , "',
    'Alder Two,1,a,Alder,""',
    'Brooks One,1,b,Brooks," Active, Active, , "',
    'Brooks Two,1,b,Brooks,"Active"',
  ].join("\n") + "\n";
  await id(page, "guest-file").setInputFiles({
    name: "attribute-review.csv", mimeType: "text/csv", buffer: Buffer.from(csv),
  });
  await id(page, "map-needs").selectOption("custom");
  await id(page, "custom-needs").fill(NEEDS);
  await id(page, "custom-needs").blur();
  await id(page, "preview-mapping").click();
  await expect(id(page, "notice")).toContainText("Preview confirmed.");
  const importing = page.waitForResponse(r => r.url().endsWith("/v1/import") && r.request().method() === "POST");
  await id(page, "import-guests").click();
  const importResponse = await importing;
  expect(importResponse.status()).toBe(200);
  const imported = await importResponse.json();
  expect(imported.guests).toHaveLength(4);
  expect(imported.guests.find(g => g.name === "Alder One").attributes[NEEDS]).toBe(QUIET);
  expect(imported.guests.find(g => g.name === "Brooks One").attributes[NEEDS]).toBe("Active");
  await expect(id(page, "notice")).toContainText("Imported 4 guests");

  await id(page, "nav-map").click();
  await addFloor(page, info, GARDEN, QUIET, true);
  await addTag(page, "floor-properties", "Shelter"); // existing floor edit, not a second creation
  await expect(id(page, "notice")).toContainText("Saved floor attributes for " + GARDEN);
  await addTable(page, info, "T1", AISLE, true, true);
  await addTag(page, "table-T1-properties", "Near exit"); // existing table edit
  await expect(page.locator('.table-editor[data-table-id="T1"] .save-state')).toContainText("Server validated");
  await addFloor(page, info, TERRACE, "Active");
  await addTable(page, info, "T2", "Window");
  await id(page, "validate-layout").click();
  await expect(id(page, "notice")).toContainText("Venue layout validated");

  // Both import and manual editing use the same normalized values. Pick a
  // single real person, then a whole registered family by their opaque IDs.
  await id(page, "nav-import").click();
  const brooksOne = imported.guests.find(g => g.name === "Brooks One");
  const alder = imported.guests.find(g => g.group_name === "Alder");
  await id(page, "guest-scope").selectOption("guest");
  await id(page, "guest-attribute-target").selectOption(brooksOne.id);
  await id(page, "guest-attribute-field").fill(NEEDS);
  // Commit the field first: choosing an existing field prefills its current
  // value on blur. Replace that actual prefill, not an earlier empty input.
  await id(page, "guest-attribute-field").blur();
  await expect(id(page, "guest-attribute-value")).toHaveValue("Active");
  await id(page, "guest-attribute-value").fill(" Active, Near exit, Active, , ");
  await expect(id(page, "guest-attribute-value")).toHaveValue(" Active, Near exit, Active, , ");
  await id(page, "apply-guest-attribute").click();
  await expect(id(page, "notice")).toContainText("Updated Needs for 1 person.");
  await id(page, "guest-scope").selectOption("family");
  await id(page, "guest-attribute-target").selectOption(alder.group_id);
  await id(page, "guest-attribute-field").fill(NEEDS);
  await id(page, "guest-attribute-field").blur();
  await expect(id(page, "guest-attribute-value")).toHaveValue(""); // mixed family values have no implicit common prefill
  expect(await id(page, "guest-attribute-value").evaluate(
    input => [...input.list.options].map(option => option.value.toLowerCase()),
  )).toContain("aisle"); // new venue attribute appears in people suggestions
  await id(page, "guest-attribute-value").fill(" Quiet, Aisle, quiet, , ");
  await expect(id(page, "guest-attribute-value")).toHaveValue(" Quiet, Aisle, quiet, , ");
  await screenshot(page, info, "03-family-comma-attributes");
  await id(page, "apply-guest-attribute").click();
  await expect(id(page, "notice")).toContainText("Updated Needs for 2 family members.");

  await id(page, "nav-rules").click();
  await propertyRule(page, 0, {
    fieldValue: QUIET, scope: "floor", match: "present", property: QUIET,
    name: "Quiet families need a quiet floor",
  });
  await propertyRule(page, 1, {
    fieldValue: "Active", scope: "floor", match: "absent", property: QUIET,
    name: "Active families avoid the quiet floor",
  });
  await expect(page.locator(".rules-list")).toContainText("Quiet families need a quiet floor");
  await screenshot(page, info, "04-floor-family-rule");
  await propertyRule(page, 2, {
    fieldValue: AISLE, scope: "table", match: "present", property: AISLE,
    name: "Aisle families need an aisle table", exerciseCustom: true,
  });
  await propertyRule(page, 3, {
    fieldValue: "Active", scope: "table", match: "absent", property: AISLE,
    name: "Active families avoid aisle tables",
  });

  // Two optional points rules demonstrate actual signed contributions
  // without changing the four hard placement rules. The conflicting soft
  // preference must pay its cost rather than silently break a hard rule.
  await propertyRule(page, 4, {
    fieldValue: QUIET, scope: "floor", match: "present", property: QUIET,
    name: "Reward quiet-family comfort", mechanism: "property_fit", mode: "soft", weight: 25,
  });
  const description = "Give this family a strong quiet-floor preference.";
  await openAppearance(page,4);
  await id(page, "rule-description-4").fill(description);
  await id(page, "rule-description-4").blur();
  await openAppearance(page,4);
  await id(page, "rule-color-4").selectOption("purple");
  await openAppearance(page,4);
  await id(page, "rule-icon-4").selectOption("star");
  await propertyRule(page, 5, {
    fieldValue: "Active", scope: "floor", match: "present", property: QUIET,
    name: "Conflicting light preference", mode: "soft", weight: 1,
  });

  // Save/load and both the configuration and drawing JSON paths must retain
  // the exact selected custom properties; no injected session or fixture plan.
  await id(page, "nav-map").click();
  await openTemplates(page);
  await id(page, "template-name").fill("Attribute review");
  await id(page, "save-template").click();
  await expect(id(page, "notice")).toContainText("Saved configuration template: Attribute review");
  const config = await downloadJSON(page, "export-configuration");
  assertVenue(config.json.zones, config.json.tables, config.json.layout);
  expect(config.json.rules).toHaveLength(6);
  expect(config.json.rules[4].description).toBe(description);
  expect(config.json.rules[4]).toMatchObject({color:"purple", icon:"star"});
  const drawing = await downloadJSON(page, "export-layout");
  expect(drawing.json.floors.find(f => f.zone_id === config.json.zones.find(z => z.name === GARDEN).id).properties)
    .toEqual(expect.arrayContaining([QUIET, "Shelter"]));
  await id(page, "layout-file").setInputFiles({
    name: "attribute-review-layout.json", mimeType: "application/json", buffer: drawing.bytes,
  });
  await expect(id(page, "notice")).toContainText("Layout imported.");
  await id(page, "validate-layout").click();
  await expect(id(page, "notice")).toContainText("Venue layout validated");
  await page.reload();
  await id(page, "nav-map").click();
  await openTemplates(page);
  await id(page, "template-select").selectOption("Attribute review");
  await id(page, "load-template").click();
  await expect(id(page, "notice")).toContainText("Loaded template Attribute review");
  await id(page, "configuration-file").setInputFiles({
    name: "attribute-review-configuration.json", mimeType: "application/json", buffer: config.bytes,
  });
  await expect(id(page, "notice")).toContainText("Imported complete configuration Attribute review");

  await id(page, "nav-rules").click();
  const solve = page.waitForResponse(r => r.url().endsWith("/v2/solve") && r.request().method() === "POST");
  await id(page, "optimize-rules").click();
  const response = await solve;
  expect(response.status()).toBe(200);
  const request = response.request().postDataJSON();
  const plan = await response.json();

  assertVenue(request.zones, request.tables, request.layout);
  const values = name => request.guests.find(g => g.name === name).attributes[NEEDS];
  expect(values("Alder One")).toBe("Quiet, Aisle");
  expect(values("Alder Two")).toBe("Quiet, Aisle");
  expect(values("Brooks One")).toBe("Active, Near exit");
  expect(values("Brooks Two")).toBe("Active");
  expect(request.rules).toHaveLength(6);
  const expected = [[QUIET, "floor", "present", QUIET, "hard"], ["Active", "floor", "absent", QUIET, "hard"],
    [AISLE, "table", "present", AISLE, "hard"], ["Active", "table", "absent", AISLE, "hard"],
    [QUIET, "floor", "present", QUIET, "soft"], ["Active", "floor", "present", QUIET, "soft"]];
  request.rules.forEach((rule, index) => {
    const [value, scope, match, property, mode] = expected[index];
    expect(rule).toMatchObject({
      enabled: true, mode, property, property_scope: scope, property_match: match,
      criterion: { subject: "family", field: "any_tag(needs)", value, op: "==" },
    });
  });
  expect(request.rules[4]).toMatchObject({mechanism:"property_fit", weight:25, description});
  expect(request.rules[5]).toMatchObject({mechanism:"property_need", weight:1});
  expect(plan.status).toBe("optimal");
  expect(plan.score_breakdown.find(row => row.rule_id === request.rules[4].id).points).toBe(25);
  expect(plan.score_breakdown.find(row => row.rule_id === request.rules[5].id).points).toBe(-2);
  expect(plan.total_score).toBe(23);
  expect(plan.not_seated).toEqual([]);
  expect(plan.assignments.flatMap(row => row.guest_names)).toHaveLength(4);
  const assignment = family => plan.assignments.find(row => row.group_name === family);
  expect(assignment("Alder").table_id).toBe("T1");
  expect(assignment("Brooks").table_id).toBe("T2");
  expect(assignment("Alder").reasons.map(reason => reason.rule_id)).toContain(request.rules[0].id);
  expect(assignment("Brooks").reasons.map(reason => reason.rule_id)).toContain(request.rules[1].id);
  const workspace = page.locator(".plan-workspace");
  await expect(workspace).toContainText(GARDEN);
  await expect(workspace).toContainText(TERRACE);
  await expect(workspace).not.toContainText(/floor-[12]/);
  await screenshot(page, info, "05-optimized-attribute-plan");

  // Reopen the already-solved rule after reload and both config round trips:
  // display-only customization survived, and actual score is still current.
  await id(page, "nav-rules").click();
  const styledRule = ruleCard(page,4);
  await openAppearance(page,4);
  await expect(id(page, "rule-description-4")).toHaveValue(description);
  await expect(id(page, "rule-color-4")).toHaveValue("purple");
  await expect(id(page, "rule-icon-4")).toHaveValue("star");
  await expect(styledRule).toHaveAttribute("data-rule-color", "purple");
  await expect(styledRule.locator(".rule-icon").first()).toBeVisible();
  await expect(styledRule).toContainText(/\+25/);
  await screenshot(page, info, "06-rule-style-customized");
  await id(page, "nav-plan").click();
  await id(page, "view-floor").click();
  await expect(id(page, "working-floor-svg")).toBeVisible();
  const breakdown = page.locator(".score-breakdown");
  const gain = breakdown.locator('.rule-score-badge[data-score-sign="positive"]').filter({hasText:/\+25/});
  const loss = breakdown.locator('.rule-score-badge[data-score-sign="negative"]').filter({hasText:/[−-]2/});
  await expect(gain).toBeVisible();
  await expect(loss).toBeVisible();
  await expect(gain.locator(".rule-score-value")).toHaveText(/\+25/);
  await expect(loss.locator(".rule-score-value")).toHaveText(/[−-]2/);
  await expect(breakdown.locator(".rule-score-legend")).toContainText(/loss.*zero.*gain/i);
  expect(Number(await gain.getAttribute("data-score-level"))).toBeGreaterThan(Number(await loss.getAttribute("data-score-level")));
  await screenshot(page, info, "07-score-plan-legend");

  const download = page.waitForEvent("download", {timeout: 15000});
  const jsonResponse = page.waitForResponse(r => r.url().endsWith("/v2/exports/json"));
  await id(page, "download-json").click();
  expect((await download).suggestedFilename()).toBe("seating-plan.json");
  const exported = await (await jsonResponse).json();
  const gardenId = request.zones.find(z => z.name === GARDEN).id;
  expect(exported.zone_names[gardenId]).toBe(GARDEN);
  expect(exported.zone_properties[gardenId]).toEqual(expect.arrayContaining([QUIET, "Shelter"]));
  expect(exported.tables.find(t => t.table_id === "T1").properties).toEqual(expect.arrayContaining([AISLE, "Near exit"]));
  await id(page, "view-print").click();
  await id(page, "print-format").selectOption("groups-table");
  const printable = page.frameLocator("#list-preview");
  await expect(printable.locator("h1")).toHaveText("Per-table pages");
  await expect(printable.locator("body")).toContainText(GARDEN);
  await expect(printable.locator("body")).toContainText(TERRACE);
  await expect(printable.locator("body")).not.toContainText(/floor-[12]/);
  await expect(printable.locator("body")).toContainText(/Floor attributes:.*Quiet/i);
  await expect(printable.locator("body")).toContainText(/Table attributes:.*Aisle/i);
  await expect(printable.locator(".person")).toHaveCount(4);
  expect(errors).toEqual([]);
});
