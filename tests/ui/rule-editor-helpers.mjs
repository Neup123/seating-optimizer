import assert from "node:assert/strict";

const cardAt = (root, index) => root.querySelector("#rule-enabled-" + index)?.closest(".rule-accordion");

export function openRule(root, index) {
  const edit = () => cardAt(root,index)?.querySelector(".expand-rule");
  assert.ok(edit(), "Expected an inline rule edit button");
  if (edit().getAttribute("aria-expanded") !== "true") edit().click();
  assert.equal(edit().getAttribute("aria-expanded"), "true");
  return cardAt(root,index);
}

export function openChunk(root, index, name) {
  const toggle = () => cardAt(root,index)?.querySelector('button[data-rule-chunk="' + name + '"]');
  openRule(root,index);
  assert.ok(toggle(), "Expected rule chunk: " + name);
  if (toggle().getAttribute("aria-expanded") !== "true") toggle().click();
  assert.equal(toggle().getAttribute("aria-expanded"), "true");
  return cardAt(root,index);
}

export function openAppearance(root, index) {
  const card = openChunk(root,index,"strength");
  const details = card.querySelector("details.rule-appearance");
  assert.ok(details, "Expected optional appearance details");
  if (!details.open) details.querySelector("summary").click();
  assert.equal(details.open,true);
  return card;
}
