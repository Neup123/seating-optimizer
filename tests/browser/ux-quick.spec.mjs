import { test, expect } from "@playwright/test";

// Small, real-API operator journeys. No production data, no fixed sleeps,
// no mocked solver and no large performance fixture. Run with npm run test:quick.
test.describe("@quick UX regression", () => {
  test.setTimeout(45000);
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

  async function navigate(page, screen) {
    const nav = page.locator("#nav-" + screen);
    await nav.click();
    await expect(nav).toHaveAttribute("aria-current", "page");
    await expect(page.locator("main h1")).toBeVisible();
  }

  async function assertFits(page, screen) {
    const dimensions = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }));
    expect(dimensions.width, screen + " page overflow").toBeLessThanOrEqual(dimensions.viewport + 1);
  }

  async function addTable(page, id, capacity) {
    await page.locator("#new-table-id").fill(id);
    await page.locator("#new-table-capacity").fill(String(capacity));
    await page.locator("#add-table").click();
    await expect(page.locator("#table-" + id + "-capacity")).toHaveValue(String(capacity));
  }

  test("small real event: import, venue, rules, solve, views, export and reload", async ({ page }, info) => {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("/");
    await navigate(page, "import");
    await page.locator("#guest-file").setInputFiles({
      name: "ux-regression.csv", mimeType: "text/csv",
      buffer: Buffer.from("Guest Name,Party Size,Language\nFamily Alpha,2,English\nFamily Beta,2,Greek\n"),
    });
    await expect(page.locator("#map-guest-name")).toHaveValue("name");
    await expect(page.locator("#map-party-size")).toHaveValue("size");
    await expect(page.locator("#map-language")).toHaveValue("attribute.language");
    await expect(page.locator("#guest-file-trigger")).toContainText("Choose guest list");
    await expect(page.locator("#import-guests")).toContainText("Import guests");
    await expect(page.locator("#map-guest-name")).toHaveAccessibleName("Mapping for Guest Name");
    expect(await page.locator(".mapping-table").evaluate(table =>
      Boolean(table.compareDocumentPosition(document.querySelector(".privacy-controls")) & Node.DOCUMENT_POSITION_FOLLOWING)
    )).toBe(true);
    await page.screenshot({path: info.outputPath("quick-import-mapping.png")});
    await page.setViewportSize({width: 390, height: 844});
    const mapping = page.locator(".mapping-table");
    const mappingSize = await mapping.evaluate(table => ({scroll: table.scrollWidth, client: table.clientWidth}));
    expect(mappingSize.scroll, "mobile mapping should not need horizontal scrolling").toBeLessThanOrEqual(mappingSize.client + 1);
    for (const select of await mapping.locator("select").all()) {
      const box = await select.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(391);
    }
    await page.screenshot({path: info.outputPath("quick-mobile-import-mapping.png"), fullPage:true});
    await page.setViewportSize({width: 1440, height: 900});
    await page.locator("#import-guests").click();
    await expect(page.locator("#notice")).toContainText("Imported 4 guests");

    await navigate(page, "map");
    await page.locator('#floor-form input[name="name"]').fill("Regression hall");
    await page.locator("#add-floor").click();
    await addTable(page, "T1", 2);
    await addTable(page, "T2", 4);
    await page.locator("#table-T2-capacity").fill("3");
    await page.locator("#table-T2-capacity").blur();
    await expect(page.locator('form[data-table-id="T2"] .save-state')).toContainText(/Saved locally|Server validated/);
    await page.screenshot({path: info.outputPath("quick-venue.png")});

    await navigate(page, "rules");
    await page.locator("#new-rule-engine").selectOption("venue");
    await page.locator("#new-rule-mechanism").selectOption("placement_by_criterion");
    const measure = await page.locator("#new-rule-mechanism").evaluate(select => {
      const style = getComputedStyle(select), canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d"); ctx.font = style.font;
      return {text: ctx.measureText(select.selectedOptions[0].textContent).width, width: select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 24};
    });
    expect(measure.text, "selected rule mechanism label should fit").toBeLessThanOrEqual(measure.width);
    const relation = await page.locator("#new-rule-engine").boundingBox();
    const mechanism = await page.locator("#new-rule-mechanism").boundingBox();
    expect(Math.abs(relation.y - mechanism.y), "desktop rule constructor should remain on one row").toBeLessThanOrEqual(1);
    await page.locator("#new-rule-mechanism").selectOption("holes_term");
    await page.locator("#add-rule").click();
    await expect(page.locator(".rule-accordion")).toHaveCount(1);
    await expect(page.locator(".rule-accordion-body")).toHaveCount(1);
    await page.screenshot({path: info.outputPath("quick-rule.png")});

    await navigate(page, "plan");
    const solveResponse = page.waitForResponse(r => r.url().endsWith("/v2/solve") && r.request().method() === "POST");
    await page.locator("#solve-plan").click();
    const response = await solveResponse;
    expect(response.ok()).toBe(true);
    const plan = await response.json();
    expect(["optimal", "feasible"]).toContain(plan.status);
    const guests = plan.assignments.flatMap(assignment => assignment.guest_ids);
    expect(guests).toHaveLength(4);
    expect(new Set(guests).size).toBe(4);
    expect(plan.tables.every(table => table.occupied <= table.capacity)).toBe(true);
    expect(response.request().postDataJSON().tables.find(table => table.id === "T2").capacity).toBe(3);
    await expect(page.locator(".working-table-section").first()).toBeVisible();
    await expect(page.locator(".working-table-section").first()).toContainText("Regression hall");
    await expect(page.locator("#plan-filter-floor option").last()).toHaveText("Regression hall");
    await expect(page.locator(".capacity-summary tbody").first()).toContainText("Regression hall");
    await page.screenshot({path: info.outputPath("quick-plan.png")});
    await page.locator(".plan-check input").first().check();
    await expect(page.locator("#plan-selection")).toContainText("people");
    await page.locator("#clear-plan-selection").click();
    await page.locator("#view-people").click();
    await page.locator("#plan-search").fill("Family Alpha");
    await expect(page.locator(".plan-entry")).toHaveCount(1);
    await page.locator("#plan-search").fill("");
    await page.locator("#view-floor").click();
    await expect(page.locator("#working-floor-svg")).toBeVisible();
    await page.locator("#view-print").click();
    await page.locator("#print-format").selectOption("people");
    await expect(page.locator("#list-preview")).toHaveAttribute("srcdoc", /Family Alpha/);
    const download = page.waitForEvent("download");
    await page.locator("#download-json").click();
    expect((await download).suggestedFilename()).toBe("seating-plan.json");
    await page.reload();
    await expect(page.locator(".pill").first()).toContainText("4 guests");
    await expect(page.locator(".pill").nth(1)).toContainText("2 tables");
    await navigate(page, "map");
    await expect(page.locator("#table-T2-capacity")).toHaveValue("3");
    await navigate(page, "rules");
    await expect(page.locator(".rule-accordion")).toHaveCount(1);
    // Real solver response must not revive a plan after inputs change in flight.
    await navigate(page, "plan");
    let release, onHeld;
    const held = new Promise(resolve => { onHeld = resolve; });
    const resume = new Promise(resolve => { release = resolve; });
    await page.route("**/v2/solve", async route => { onHeld(); await resume; await route.continue(); });
    await page.locator("#solve-plan").click();
    await held;
    await navigate(page, "rules");
    await page.locator("#rule-weight-0").selectOption("25");
    await navigate(page, "plan");
    await expect(page.locator("#stale-plan-preview")).toBeVisible();
    release();
    await expect(page.locator("#notice")).toContainText("Planning inputs changed while optimizing");
    await expect(page.locator("#download-json")).toHaveCount(0);
    await page.unroute("**/v2/solve");
    await page.locator("#solve-plan").click();
    await expect(page.locator("#download-json")).toBeVisible();
    // A replacement draft must not destroy an accepted list or its seating.
    await navigate(page, "import");
    await page.locator("#guest-file").setInputFiles({
      name:"replacement-bad.csv", mimeType:"text/csv",
      buffer:Buffer.from("Guest Name,Party Size,Language\nReplacement,invalid,Greek\n")
    });
    await expect(page.locator("#map-party-size")).toHaveValue("size");
    await expect(page.locator(".pill").first()).toHaveText("4 guests");
    await expect(page.locator("#import-draft-notice")).toContainText("current guest list");
    await page.locator("#import-guests").click();
    await expect(page.locator("#notice")).toContainText("Import blocked");
    await expect(page.locator(".pill").first()).toHaveText("4 guests");
    await page.reload();
    await navigate(page, "import");
    await expect(page.locator("#import-guests")).toBeDisabled();
    await expect(page.locator("#map-party-size")).toBeDisabled();
    await expect(page.locator(".draft-status").first()).toContainText("Re-select");
    await navigate(page, "plan");
    await expect(page.locator("#download-json")).toBeVisible();
    await expect(page.locator("#import-draft-notice")).toBeVisible();
    await navigate(page, "import");
    await page.locator("#discard-import-draft").click();
    await expect(page.locator("#import-draft-notice")).toHaveCount(0);
    await expect(page.locator(".pill").first()).toHaveText("4 guests");
    await expect(page.locator(".mapping-table")).toHaveCount(0);
    await page.locator("#guest-file").setInputFiles({
      name:"replacement-good.csv", mimeType:"text/csv",
      buffer:Buffer.from("Guest Name,Party Size,Language\nReplacement,2,Greek\n")
    });
    await expect(page.locator("#import-guests")).toBeEnabled();
    await page.locator("#import-guests").click();
    await expect(page.locator("#notice")).toContainText("Imported 2 guests");
    await expect(page.locator("#import-guests")).toBeDisabled();
    await expect(page.locator("#import-draft-notice")).toHaveCount(0);
    await navigate(page, "plan");
    await expect(page.locator("#stale-plan-preview")).toBeVisible();
    await expect(page.locator("#download-json")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("workspace stays top-aligned and measured forms share the heading edge", async ({ page }, info) => {
    await page.goto("/");
    const desktopY = [];
    for (const screen of ["import", "rules", "map", "plan"]) {
      await navigate(page, screen);
      const heading = await page.locator("main h1").boundingBox();
      desktopY.push(heading.y);
      const form = screen === "rules" ? page.locator(".rules-v2") :
        page.locator("main .form-measure").first();
      if (screen !== "plan") {
        await expect(form).toBeVisible();
        const bounds = await form.boundingBox();
        expect(Math.abs(bounds.x - heading.x), screen + " heading/form left edges").toBeLessThanOrEqual(1);
      }
      await assertFits(page, screen);
    }
    expect(Math.max(...desktopY) - Math.min(...desktopY), "desktop heading must not jump").toBeLessThanOrEqual(1);
    await navigate(page, "rules");
    await page.screenshot({path: info.outputPath("quick-rules-empty-aligned.png")});
    await page.setViewportSize({width: 390, height: 844});
    for (const screen of ["import", "rules", "map", "plan"]) {
      await navigate(page, screen);
      const sidebar = await page.locator(".sidebar").boundingBox();
      const heading = await page.locator("main h1").boundingBox();
      expect(sidebar.height, screen + " mobile navigation height").toBeLessThanOrEqual(130);
      expect(heading.y - (sidebar.y + sidebar.height), screen + " mobile header gap").toBeLessThanOrEqual(30);
      await assertFits(page, screen);
    }
  });

  test("responsive empty and configured screens stay navigable; active state and focus are visible", async ({ page }, info) => {
    await page.setViewportSize({width: 320, height: 844});
    await page.goto("/");
    const nav = page.locator(".nav");
    await expect(nav).toBeVisible();
    const tabs = nav.getByRole("button");
    await expect(tabs).toHaveCount(4);
    const navBox = await nav.boundingBox();
    expect(navBox).not.toBeNull();
    for (const name of ["Guest import", "Rules", "Venue map", "Seating plan"]) {
      const tab = nav.getByRole("button", {name, exact:true});
      await expect(tab).toBeVisible();
      const box = await tab.boundingBox();
      expect(box).not.toBeNull();
      expect(box.x, name + " left edge").toBeGreaterThanOrEqual(navBox.x - 1);
      expect(box.x + box.width, name + " right edge").toBeLessThanOrEqual(navBox.x + navBox.width + 1);
      expect(box.height, name + " touch target").toBeGreaterThanOrEqual(40);
      await tab.click();
      await expect(nav.getByRole("button", {name, exact:true})).toHaveAttribute("aria-current", "page");
    }
    await page.screenshot({path: info.outputPath("quick-mobile-navigation-320.png")});
    await page.setViewportSize({width: 390, height: 844});
    for (const screen of ["import", "map", "rules", "plan"]) {
      await navigate(page, screen);
      await assertFits(page, screen);
      await expect(page.locator(".nav [aria-current=page]")).toHaveCount(1);
    }
    await navigate(page, "map");
    await page.locator('#floor-form input[name="name"]').fill("Mobile hall");
    await page.locator("#add-floor").click();
    await expect(page.locator("#venue-mobile-map")).toHaveAttribute("aria-pressed", "true");
    await page.locator("#venue-mobile-tables").click();
    await addTable(page, "M1", 4);
    await expect(page.locator(".venue-table-settings")).toBeVisible();
    await assertFits(page, "mobile table editor");
    await page.screenshot({path: info.outputPath("quick-mobile-tables.png")});
    await page.locator("#venue-mobile-map").click();
    await expect(page.locator("#map-editor-svg")).toBeVisible();
    await expect(page.locator(".venue-table-settings")).toBeHidden();
    await assertFits(page, "mobile map");
    await navigate(page, "rules");
    await page.locator("#new-rule-engine").selectOption("venue");
    await page.locator("#new-rule-mechanism").selectOption("holes_term");
    await page.locator("#add-rule").click();
    await expect(page.locator(".rule-accordion-body")).toHaveCount(1);
    const settings = page.locator(".rule-accordion-body > .control-row").first();
    const mode = await settings.locator("select").nth(0).boundingBox();
    const effect = await settings.locator("select").nth(1).boundingBox();
    expect(Math.abs(mode.y - effect.y), "related mobile rule settings should share a row").toBeLessThanOrEqual(1);
    const weightFit = await page.locator("#rule-weight-0").evaluate(select => {
      const style = getComputedStyle(select), ctx = document.createElement("canvas").getContext("2d");
      ctx.font = style.font;
      return {text: ctx.measureText(select.selectedOptions[0].textContent).width, width: select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 24};
    });
    expect(weightFit.text, "mobile weight label and point value must both fit").toBeLessThanOrEqual(weightFit.width);
    await assertFits(page, "mobile expanded rule");
    await page.screenshot({path: info.outputPath("quick-mobile-rule.png")});
    // Native keyboard focus must stay inside the screen and reach its controls.
    await page.locator("#new-rule-engine").focus();
    await page.locator("#new-rule-engine").selectOption("intra");
    await expect(page.locator("#new-rule-engine")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator("#new-rule-mechanism")).toBeFocused();
    await page.setViewportSize({width: 768, height: 1024});
    await assertFits(page, "tablet expanded rule");
  });
});
