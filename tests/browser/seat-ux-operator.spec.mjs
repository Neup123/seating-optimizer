import { test, expect } from "@playwright/test";
import { openAppearance, openChunk, ruleCard } from "./rule-editor-helpers.mjs";

// Evidence is an uncropped page PNG. 1600 CSS pixels * DSF 2 = 3200 device pixels.
test.use({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
const byId = (page, id) => page.locator("#" + id);
const GARDEN = "Garden Hall";
const TERRACE = "Terrace";
const FAMILIES = [
  ["Alder", 4, "Brown"], ["Brooks", 4, "Blue"], ["Clay", 4, "Green"],
  ["Dune", 3, "Green"], ["Elm", 3, "Brown"], ["Fern", 3, "Blue"],
  ["Grove", 3, "Gold"], ["Heath", 3, "Gold"],
];

async function screenshot(page, info, name) {
  expect(await page.evaluate(() => window.devicePixelRatio)).toBe(2);
  const bytes = await page.screenshot({
    path: info.outputPath(name + ".png"), fullPage: true, scale: "device", animations: "disabled",
  });
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(bytes.readUInt32BE(16)).toBe(3200);
  expect(bytes.readUInt32BE(20)).toBeGreaterThanOrEqual(2000);
}

async function newFloor(page, name) {
  const form = byId(page, "floor-form");
  await form.locator('input[name="name"]').fill(name);
  await form.locator('input[name="width"]').fill("540");
  await form.locator('input[name="height"]').fill("400");
  await byId(page, "add-floor").click();
  await expect(byId(page, "floor-select").locator("option:checked")).toHaveText(name);
}

async function addTable(page, id, accessible = false) {
  await byId(page, "new-table-id").fill(id);
  await byId(page, "new-table-capacity").fill("8");
  if (accessible) {
    // The attribute is visible before expanding advanced geometry.
    const flag = byId(page, "new-table-properties-accessible");
    await expect(flag).toBeVisible();
    await expect(flag.locator("..")).toContainText("Accessible");
    await flag.check();
  }
  await byId(page, "add-table").click();
  await expect(page.locator('#map-editor-svg [data-table-id="' + id + '"]')).toBeVisible();
}

async function addRule(page, engine, mechanism, index) {
  await byId(page, "new-rule-engine").selectOption(engine);
  await byId(page, "new-rule-mechanism").selectOption(mechanism);
  await byId(page, "add-rule").click();
  await expect(byId(page, "rule-enabled-" + index)).not.toBeChecked();
}

async function nameRule(page, index, name) {
  const input = (await openAppearance(page,index)).locator(".rule-accordion-body").getByLabel("Name", { exact: true });
  await input.fill(name);
  await input.blur();
}

test("operator review: named floors, safe import and draft defaults, real hard rules and print", async ({ page }, info) => {
  test.setTimeout(150000);
  const errors = [];
  let imports = 0;
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/v1/import" && request.method() === "POST") imports++;
  });
  await page.goto("/");
  const csv = ["Guest Name,Party Size,Family ID,Family Name,Mobility,Clan"];
  for (const [family, size, clan] of FAMILIES) {
    for (let person = 1; person <= size; person++) {
      csv.push([
        family + " Guest " + person, "1", family.toLowerCase(), family,
        family === "Alder" && person === 1 ? "wheelchair" : "mobile", clan,
      ].join(","));
    }
  }
  await byId(page, "guest-file").setInputFiles({
    name: "eight-families.csv", mimeType: "text/csv", buffer: Buffer.from(csv.join("\n") + "\n"),
  });
  await expect(byId(page, "guest-file-trigger")).toContainText(/Choose|Upload/i);
  await expect(byId(page, "preview-mapping")).toContainText("Confirm preview");
  await expect(byId(page, "import-guests")).toContainText(/Import/i);
  // A real custom column mapped through the UI, not an injected app state.
  await byId(page, "map-clan").selectOption("custom");
  const clan = byId(page, "custom-clan");
  await clan.fill("clan");
  await clan.blur();
  await byId(page, "import-guests").click();
  await expect(byId(page, "notice")).toContainText("Confirm the preview before importing.");
  expect(imports).toBe(0);
  await screenshot(page, info, "01-import-labels-blocked");
  await byId(page, "preview-mapping").click();
  await expect(byId(page, "notice")).toContainText("Preview confirmed.");
  await byId(page, "import-guests").click();
  await expect(byId(page, "notice")).toContainText("Imported 27 guests");
  expect(imports).toBe(1);

  await byId(page, "nav-map").click();
  const floorForm = byId(page, "floor-form");
  await expect(floorForm.locator('input[name="name"]')).toHaveValue("");
  await expect(floorForm.getByText(/Canvas width.*\(map units\)/i)).toBeVisible();
  await expect(floorForm.getByText(/Canvas height.*\(map units\)/i)).toBeVisible();
  await byId(page, "add-floor").click();
  await expect(byId(page, "floor-dimensions-help")).toContainText("drawing size and proportions");
  await expect(byId(page, "floor-form-error")).toBeVisible();
  await expect(byId(page, "floor-form-error")).toContainText("Enter a floor name");
  await screenshot(page, info, "02-empty-floor-guidance");
  await newFloor(page, GARDEN);
  await addTable(page, "T1", true);
  await addTable(page, "T2");
  await addTable(page, "T3");
  // Choose only the three actual table rectangles, not their resize affordances.
  const positions = await page.locator("#map-editor-svg [data-table-id]").evaluateAll(groups =>
    groups.map(group => Number(group.querySelector("rect").getAttribute("y"))));
  expect(positions).toHaveLength(3);
  expect(new Set(positions).size).toBeGreaterThan(1);
  await expect(byId(page, "map-editor-svg")).toHaveAttribute("aria-label", /Garden Hall/);
  await screenshot(page, info, "03-map-new-tables");
  await newFloor(page, TERRACE);
  await addTable(page, "T4");
  await byId(page, "validate-layout").click();
  await expect(byId(page, "notice")).toContainText("Venue layout validated");

  await byId(page, "nav-rules").click();
  await addRule(page, "inter", "criterion_pairs", 0);
  await openChunk(page,0,"who");
  await byId(page, "criterion-field").selectOption("clan");
  await expect(byId(page, "criterion-field").locator("option:checked")).toHaveText("Clan");
  await expect(byId(page, "criterion-value")).toHaveValue("null");
  await expect(byId(page, "criterion-value").locator("option:checked")).toHaveText("Any known value");
  await expect(byId(page, "criterion-op").locator("option:checked")).toHaveText(/^is$/i);
  await expect(byId(page, "criterion-op").locator('option[value="!="]')).toHaveText(/is not/i);
  await expect(byId(page, "criterion-op").locator('option[value="in"]')).toHaveText(/one of/i);
  await screenshot(page, info, "04-any-value-inactive");
  await openChunk(page,0,"strength");
  await expect(page.locator(".rule-chunk-panel:visible")).toContainText("More points make this preference count more");
  await byId(page, "rule-enabled-0").check();

  await addRule(page, "venue", "locked_assignment", 1);
  await openChunk(page,1,"who");
  await expect(byId(page, "rule-target")).toHaveValue("");
  await expect(byId(page, "rule-table")).toHaveValue("");
  await expect(byId(page, "rule-target").locator("option:checked")).toHaveText("Choose a family");
  await expect(byId(page, "rule-table").locator("option:checked")).toHaveText("Choose a table");
  await screenshot(page, info, "05-lock-empty-inactive");
  await byId(page, "rule-target").selectOption({ label: "Brooks" });
  await openChunk(page,1,"where");
  await byId(page, "rule-table").selectOption("T2");
  await nameRule(page,1,"Brooks lock");
  await byId(page, "rule-enabled-1").check();

  await addRule(page, "venue", "property_need", 2);
  await openChunk(page,2,"who");
  await expect(byId(page, "criterion-field")).toHaveValue("");
  await expect(byId(page, "rule-property")).toHaveValue("");
  await screenshot(page, info, "06-property-empty-inactive");
  await byId(page, "criterion-field").selectOption("mobility");
  await expect(byId(page, "criterion-field").locator("option:checked")).toHaveText(/mobility|accessibility/i);
  await byId(page, "criterion-value").selectOption(JSON.stringify("wheelchair"));
  await openChunk(page,2,"where");
  await byId(page, "rule-property").selectOption("accessible");
  await openChunk(page,2,"strength");
  await byId(page, "rule-mode-2").selectOption("hard");
  await nameRule(page,2,"Accessible seating");
  await byId(page, "rule-enabled-2").check();

  await addRule(page, "venue", "placement_by_criterion", 3);
  await openChunk(page,3,"who");
  await byId(page, "criterion-field").selectOption("clan");
  await byId(page, "criterion-value").selectOption(JSON.stringify("Green"));
  await openChunk(page,3,"strength");
  await byId(page, "rule-mode-3").selectOption("hard");
  await openChunk(page,3,"where");
  const floorChoice = ruleCard(page,3).locator(".rule-accordion-body").getByRole("checkbox", { name: TERRACE, exact: true });
  await expect(floorChoice).not.toBeChecked();
  await floorChoice.check();
  await nameRule(page,3,"Green clan on Terrace");
  await byId(page, "rule-enabled-3").check();

  const solve = page.waitForResponse(r => r.url().endsWith("/v2/solve") && r.request().method() === "POST");
  await byId(page, "optimize-rules").click();
  const response = await solve;
  expect(response.status()).toBe(200);
  const request = response.request().postDataJSON();
  const plan = await response.json();
  expect(plan.status).toBe("optimal");
  expect(plan.not_seated).toEqual([]);
  expect(plan.assignments.flatMap(row => row.guest_ids)).toHaveLength(27);
  expect(new Set(plan.assignments.map(row => row.group_id)).size).toBe(8);
  expect(plan.tables).toHaveLength(4);
  expect(request.rules).toHaveLength(4);
  expect(request.rules.every(rule => rule.enabled)).toBe(true);
  expect(request.rules[0].criterion).toMatchObject({ field: "clan", op: "==", value: null });
  const a = name => plan.assignments.find(row => row.group_name === name);
  for (const [family, table, ruleIndex] of [["Alder", "T1", 2], ["Brooks", "T2", 1], ["Clay", "T4", 3], ["Dune", "T4", 3]]) {
    expect(a(family)?.table_id).toBe(table);
    expect(a(family)?.reasons.map(reason => reason.rule_id)).toContain(request.rules[ruleIndex].id);
  }
  // An unrelated family must not be credited with the wheelchair requirement.
  expect(a("Brooks").reasons.map(reason => reason.rule_id)).not.toContain(request.rules[2].id);

  const workspace = page.locator(".plan-workspace");
  await expect(workspace).toContainText(GARDEN);
  await expect(workspace).toContainText(TERRACE);
  await expect(workspace).not.toContainText(/floor-[12]/);
  await screenshot(page, info, "07-tables-real-floor-names");
  await byId(page, "view-floor").click();
  await expect(byId(page, "view-table")).toBeVisible();
  await expect(byId(page, "view-people")).toBeVisible();
  await expect(byId(page, "plan-floor-select").locator("option")).toHaveText([GARDEN, TERRACE]);
  await expect(byId(page, "working-floor-svg")).toHaveAttribute("aria-label", /Garden Hall/);
  await screenshot(page, info, "08-plan-map-navigation");
  await byId(page, "view-people").click();
  await expect(workspace).toContainText(GARDEN);
  await expect(workspace).toContainText(TERRACE);
  await expect(workspace).not.toContainText(/floor-[12]/);
  for (const [family, reason] of [["Alder", /accessible/i], ["Brooks", /lock/i], ["Clay", /Green.*Terrace|Terrace.*Green/i]]) {
    const row = workspace.locator(".plan-entry").filter({ has: page.getByLabel("Select " + family, { exact: true }) });
    await row.getByRole("button", { name: "Details", exact: true }).click();
    await expect(row.locator(".plan-details")).toContainText(reason);
  }
  await screenshot(page, info, "09-people-hard-reasons");

  const download = page.waitForEvent("download");
  const jsonResponse = page.waitForResponse(r => r.url().endsWith("/v2/exports/json"));
  await byId(page, "download-json").click();
  expect((await download).suggestedFilename()).toBe("seating-plan.json");
  expect(await (await jsonResponse).json()).toMatchObject({
    zone_names: { "floor-1": GARDEN, "floor-2": TERRACE },
  });

  await byId(page, "view-print").click();
  await byId(page, "print-format").selectOption("groups-table");
  const printable = page.frameLocator("#list-preview");
  await expect(printable.locator("h1")).toHaveText("Per-table pages");
  await expect(printable.locator("section.print-group.split")).toHaveCount(4);
  await expect(printable.locator(".person")).toHaveCount(27);
  await expect(printable.locator("body")).toContainText("Alder Guest 1");
  await expect(printable.locator("body")).toContainText(GARDEN);
  await expect(printable.locator("body")).toContainText(TERRACE);
  await expect(printable.locator("body")).not.toContainText(/floor-[12]/);
  await screenshot(page, info, "10-per-table-pages-preview");
  await page.emulateMedia({ media: "print" });
  await expect(printable.locator("section.print-group.split").nth(1)).toHaveCSS("break-before", "page");
  expect(errors).toEqual([]);
});
