import { expect } from "@playwright/test";

// Rule indexes belong to the saved policy, not the presentation order. The
// active inline creation slot may temporarily bring the newest draft forward.
export const ruleCard = (page, index) => page.locator(".rule-accordion")
  .filter({ has: page.locator("#rule-enabled-" + index) });

export async function openRule(page, index) {
  const card = ruleCard(page, index);
  const edit = card.locator(".expand-rule");
  if (await edit.getAttribute("aria-expanded") !== "true") await edit.click();
  await expect(edit).toHaveAttribute("aria-expanded", "true");
  return card;
}

export async function openChunk(page, index, chunk) {
  const card = await openRule(page, index);
  const toggle = card.locator(`button[data-rule-chunk="${chunk}"]`);
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  return card;
}

export async function openAppearance(page, index) {
  const card = await openChunk(page, index, "strength");
  const details = card.locator("details.rule-appearance");
  if (!(await details.evaluate(node => node.open))) await details.locator("summary").click();
  return card;
}
