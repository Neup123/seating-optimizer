import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ruleColorOptions } from "../../src/seating_optimizer/api/web/rule-visuals.js";

const css = readFileSync(new URL("../../src/seating_optimizer/api/web/style.css", import.meta.url), "utf8");
function blockFor(selector) {
  // Restrict to a full selector line, never a suffix of a selector such as
  // the unavailable-score track override.
  const atLineStart = "\n" + selector + "{";
  const offset = css.indexOf(atLineStart);
  assert.notEqual(offset,-1,"missing visual CSS selector "+selector);
  const start = offset + atLineStart.length;
  return css.slice(start,css.indexOf("}",start));
}
function hex(block,name) {
  const match=block.match(new RegExp("(?:^|;|\\s)"+name+"\\s*:\\s*(#[0-9a-f]{6})(?=\\s|;|$)","i"));
  assert.ok(match,"missing plain six-digit color for "+name+" in "+block.trim());
  return match[1];
}
function luminance(color) {
  const linear = color.slice(1).match(/../g).map(pair=>parseInt(pair,16)/255)
    .map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);
  return 0.2126*linear[0]+0.7152*linear[1]+0.0722*linear[2];
}
function contrast(a,b) {
  const x=luminance(a),y=luminance(b);
  return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);
}
test("every supported rule appearance has readable foreground on its tint",()=>{
  // Static palette regression only; not a whole rendered accessibility audit.
  for(const {value} of ruleColorOptions()) {
    if(value==="auto") continue;
    const block=blockFor('[data-rule-color="'+value+'"]');
    assert.ok(contrast(hex(block,"--rule-accent"),hex(block,"--rule-tint"))>=4.5,
      "unreadable rule accent "+value);
  }
});
test("signed score foregrounds and directional fills remain distinct from the track",()=>{
  for(const sign of ["positive","negative","zero"]) {
    const block=blockFor('.rule-score-badge[data-score-sign="'+sign+'"]');
    assert.ok(contrast(hex(block,"--score-fg"),hex(block,"--score-bg"))>=4.5,
      "unreadable signed points "+sign);
  }
  const track=hex(blockFor(".rule-score-track"),"background");
  for(const sign of ["negative","positive"]) {
    const fill=hex(blockFor(".rule-score-half.is-"+sign+" .rule-score-fill"),"background");
    assert.ok(contrast(fill,track)>=3,"indistinct "+sign+" bar");
  }
  assert.ok(blockFor('.rule-score-badge[data-score-sign="unknown"] .rule-score-track').includes("display:none"),
    "unavailable scores should not look like a measured zero");
});
