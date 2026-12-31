import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { renderGenericRules, describeRuleEffect } from "../../src/seating_optimizer/api/web/v2-rules.js";
import { openChunk } from "./rule-editor-helpers.mjs";

function setup() {
  const dom = new JSDOM("<!doctype html><html><body><main></main></body></html>", {url:"http://localhost/"});
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  const root = document.querySelector("main");
  const catalog = [{engine:"venue",mechanism:"property_need",modes:["hard","soft"],polarities:["penalty"],
    property_predicate:{scopes:["table","floor"], matches:["present","absent"],
      defaults:{property_scope:"table",property_match:"present"}}}];
  const rule = {id:"rule-1",name:"Quiet floor for Birch",description:"A private planning label only",
    engine:"venue",mechanism:"property_need",mode:"hard",polarity:null,weight:null,enabled:false,
    criterion:{subject:"guest",field:"party",op:"==",value:"birch"},
    property_scope:"floor",property_match:"present",property:"Quiet"};
  const state = {rules:[rule],ruleEngine:"venue",ruleMechanism:"property_need",catalog,
    guests:[{id:"g1",group_id:"birch",group_name:"Birch family",name:"Birch 1",attributes:{language:"English"}}],
    tables:[{id:"T1",zone_id:"garden",capacity:4,properties:["accessible"]}],
    zones:[{id:"garden",name:"Garden",properties:["Quiet"]},
      {id:"terrace",name:"Terrace",properties:["Open air"]}],
    nextRule:2,expandedRuleId:null};
  const invalidations = [];
  const render = () => root.replaceChildren(renderGenericRules(state,{
    changed:invalidate=>{ invalidations.push(invalidate);render(); },announce:()=>{},
  }));
  function set(selector,value) {
    const control = root.querySelector(selector);
    assert.ok(control,selector);
    control.value = value;
    control.dispatchEvent(new dom.window.Event("change",{bubbles:true}));
  }
  render();
  return {dom,root,state,rule,render,set,invalidations};
}

test("closed cards and chunk changes do not mutate a rule; controlled panels and summaries remain connected",()=>{
  const {root,rule,set,invalidations} = setup();
  const original = JSON.stringify(rule);
  assert.equal(root.querySelector(".rule-accordion-body"),null);
  assert.equal(root.querySelector(".expand-rule").getAttribute("aria-expanded"),"false");
  assert.doesNotMatch(root.querySelector(".rule-accordion-head").textContent,/A private planning label/);
  let card = openChunk(root,0,"where");
  const toggles = [...card.querySelectorAll("button[data-rule-chunk]")];
  assert.deepEqual(toggles.map(b=>b.dataset.ruleChunk),["who","where","strength"]);
  for (const button of toggles) {
    const panel = document.getElementById(button.getAttribute("aria-controls"));
    assert.ok(panel && card.contains(panel));
    assert.equal(panel.hidden, button.dataset.ruleChunk !== "where");
    assert.equal(button.getAttribute("aria-expanded"), String(!panel.hidden));
    assert.ok(button.querySelector(".rule-chunk-summary").textContent.trim());
  }
  assert.equal(JSON.stringify(rule),original);
  assert.ok(invalidations.every(value=>value===false),"navigation does not mark a plan stale");
  set("#rule-property-match","absent");
  card = root.querySelector(".rule-accordion");
  assert.equal(card.querySelector(".rule-summary").textContent,"Birch family must sit on floors without Quiet.");
  assert.match(describeRuleEffect({...rule,mechanism:"property_fit",mode:"soft",polarity:"reward",weight:5}),
    /^Selected family earns points once/);
  assert.match(card.querySelector(".rule-match-count").textContent,/Loaded data: 1 matching family · 1 matching floor/);
  assert.equal(rule.enabled,false);
  assert.equal(rule.property_match,"absent");
});

test("incomplete or non-equivalent selectors never claim an affected count",()=>{
  const {root,state,rule,render} = setup();
  // Python casefold can match Unicode in ways a browser toLowerCase cannot
  // reproduce. Even on this synthetic fixture there is no invented place
  // count for that selector, nor a guessed count for an arbitrary criterion.
  rule.criterion={subject:"guest",field:"language",op:"==",value:null};
  rule.property="Straße";
  openChunk(root,0,"where");
  assert.equal(root.querySelector(".rule-match-count"),null);
  rule.property="";
  state.zones=[];
  render();
  assert.equal(root.querySelector(".rule-match-count"),null);
  assert.equal(rule.enabled,false);
});
