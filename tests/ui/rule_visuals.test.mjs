import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createApp } from "../../src/seating_optimizer/api/web/app.js";
import { renderPlanWorkspace } from "../../src/seating_optimizer/api/web/plan-workspace.js";
import { rulePresentation, ruleColorOptions, ruleIconOptions, renderRuleIcon,
  renderScoreBadge, renderScoreLegend, scoreScale, planScoreScale } from "../../src/seating_optimizer/api/web/rule-visuals.js";

function dom() {
  const instance=new JSDOM("<!doctype html><html><body><main id='root'></main></body></html>",{url:"http://localhost/"});
  globalThis.document=instance.window.document;
  globalThis.window=instance.window;
  return instance;
}
const value=node=>node.querySelector(".rule-score-value").textContent;
const fill=(node,side)=>parseFloat(node.querySelector(".rule-score-half.is-"+side+" .rule-score-fill").style.width);

const rules=[
  {id:"fit",name:"Place families near window",engine:"venue",mechanism:"property_fit",property_scope:"table",mode:"soft",color:"teal",icon:"star"},
  {id:"need",name:"Keep the floor accessible",engine:"venue",mechanism:"property_need",property_scope:"floor",mode:"soft"},
  {id:"hard",name:"Required accessible floor",engine:"venue",mechanism:"property_need",property_scope:"floor",mode:"hard",icon:"check",color:"floor"},
  {id:"pattern",name:"Avoid single family patterns",engine:"inter",mechanism:"table_pattern",mode:"soft",color:"amber",icon:"table"}
];
const plan={session_id:"appearance",status:"feasible",total_score:18,solve_seconds:0.1,
  zone_names:{garden:"Garden Hall"},zone_properties:{garden:["Step-free"]},
  tables:[{table_id:"A",name:"Garden table",zone_id:"garden",capacity:4,occupied:2,empty_seats:2,properties:["Window"]},
    {table_id:"B",zone_id:"garden",capacity:4,occupied:1,empty_seats:3}],
  layout:{floors:[{zone_id:"garden",width:440,height:240,tables:[
    {table_id:"A",shape:"rectangle",x:20,y:25,width:160,height:100},
    {table_id:"B",shape:"rectangle",x:220,y:25,width:160,height:100}]}]},
  score_breakdown:[{rule_id:"fit",points:25},{rule_id:"need",points:-2},{rule_id:"pattern",points:-5},
    {rule_id:"zero",points:0}],
  pattern_matches:[{rule_id:"pattern",table_id:"B",description:"Recorded table pattern",points:-5}],
  compromises:[{rule_id:"need",description:"Preference not fulfilled",lost_points:2}],
  assignments:[
    {group_id:"alpha",group_name:"Alpha",table_id:"A",guest_ids:["g1","g2"],guest_names:["Alex","Ariel"],points:0,
      reasons:[{rule_id:"hard",description:"Floor provides the required attribute",points:0}],
      guest_attributes:[{private_note:"Do not render this attribute"},{}]},
    {group_id:"beta",group_name:"Beta",table_id:"B",guest_ids:["g3"],guest_names:["Blair"],points:-0.5,
      reasons:[{rule_id:"need",description:"An actual half-point contribution",points:-0.5}]}
  ],
  conflicting_constraints:[],message:"Synthetic test plan"};

// Unit tests inspect presentation; the independent solver tests are the source
// of truth for the plan values. We never re-evaluate a rule in the browser.
test("appearance defaults follow the real condition scope; unsafe or missing tokens never become CSS or SVG",()=>{
  const d=dom();
  assert.deepEqual(rulePresentation(rules[0]),{color:"teal",icon:"star",colorLabel:"Teal",iconLabel:"Preference",scopeLabel:"Table condition"});
  assert.equal(rulePresentation(rules[1]).color,"floor");
  assert.equal(rulePresentation({mechanism:"property_need",property_match:"absent"}).icon,"avoid");
  assert.equal(rulePresentation({mechanism:"split_term"}).color,"family");
  assert.equal(rulePresentation({mechanism:"criterion_pairs"}).color,"global");
  assert.equal(rulePresentation({shape:"attribute_grouping"}).color,"global");
  const unsafe=rulePresentation({mechanism:"locked_assignment",color:"url(https://bad.example)",icon:"<script>"});
  assert.equal(unsafe.color,"family");assert.equal(unsafe.icon,"lock");
  assert.equal(rulePresentation({mechanism:Object.create(null),color:Object.create(null),icon:null}).color,"neutral");
  assert.equal(rulePresentation(undefined).icon,"info");
  assert.ok(ruleColorOptions().some(x=>x.value==="auto"));
  assert.ok(ruleIconOptions().some(x=>x.value==="check"));
  assert.ok(!ruleColorOptions().some(x=>x.value===unsafe.color && x.label.includes("url(")));
  const icon=renderRuleIcon("<script>",{label:"Information"});
  assert.equal(icon.dataset.ruleIcon,"info");assert.equal(icon.getAttribute("aria-label"),"Information");
  assert.equal(icon.querySelectorAll("svg path").length,1);assert.equal(icon.querySelector("script"),null);
  d.window.close();
});

test("signed score uses an accessible common compressed magnitude scale, exact fractions, and zero/unknown states",()=>{
  const d=dom();
  const maxMagnitude=scoreScale([25,-2,0,-0.5,1_000_000,null,"999999999"]);
  assert.equal(maxMagnitude,1_000_000);
  assert.equal(planScoreScale([{points:5,terms:{positive:9,negative:-8}}]),9);
  const positive=renderScoreBadge(25,{maxMagnitude}),negative=renderScoreBadge(-2,{maxMagnitude});
  const half=renderScoreBadge(-0.5,{maxMagnitude}),zero=renderScoreBadge(0,{maxMagnitude});
  const unknown=renderScoreBadge(null,{maxMagnitude}),small=renderScoreBadge(0.001,{maxMagnitude});
  assert.equal(value(positive),"+25 points");assert.equal(value(negative),"-2 points");
  assert.equal(value(half),"-0.5 points");assert.equal(value(zero),"0 points");
  assert.equal(value(unknown),"Score unavailable");assert.equal(value(renderScoreBadge(1,{unit:"pts"})),"+1 pts");
  assert.equal(positive.dataset.scoreSign,"positive");assert.equal(negative.dataset.scoreSign,"negative");
  assert.equal(zero.dataset.scoreSign,"zero");assert.equal(unknown.dataset.scoreSign,"unknown");
  assert.equal(fill(positive,"negative"),0);assert.equal(fill(negative,"positive"),0);
  assert.ok(fill(positive,"positive")>fill(negative,"negative"));
  assert.ok(Number(positive.dataset.scoreLevel)>Number(negative.dataset.scoreLevel));
  assert.ok(fill(small,"positive")>=10);assert.ok(fill(half,"negative")>=10);
  assert.equal(fill(zero,"negative")+fill(zero,"positive"),0);
  assert.equal(fill(unknown,"negative")+fill(unknown,"positive"),0);
  assert.match(negative.getAttribute("aria-label"),/-2 points.*loss.*compressed scale maximum 1000000/);
  assert.match(renderScoreLegend().textContent,/compressed scale keeps small nonzero scores visible/);
  assert.match(renderScoreLegend().textContent,/Loss \(−\).*gain \(\+\)/);
  d.window.close();
});

test("map/table condition references are real, and the per-table pattern scale uses only recorded pattern scores",()=>{
  const d=dom();
  const state={plan,rules,view:"floor",focusedFloor:"garden",focusedTableId:"A",expandedPartyKey:"alpha@A"};
  const callbacks={partyName:a=>a.group_name,partyMembers:a=>a.guest_names,refresh:()=>{},
    proposeReassignment:()=>{},applyReassignment:()=>{},removeInstruction:()=>{},unseatParty:()=>{}};
  const view=renderPlanWorkspace(state,callbacks);
  assert.equal(view.querySelectorAll(".table-rule-effects").length,0,"No plan-level score is attributed to table A");
  const references=view.querySelector(".table-rule-references");
  assert.match(references.textContent,/Required accessible floor/);
  assert.match(references.textContent,/not a table score/);
  assert.equal(references.querySelector("[data-rule-color='floor'] .rule-icon").dataset.ruleIcon,"check");
  assert.equal(references.querySelectorAll(".rule-score-badge").length,0);
  assert.match(view.querySelector(".plan-details").textContent,/Plan-wide scoring \(not attributed to this family\)/);
  assert.match(view.querySelector(".plan-details").textContent,/\+25 points/);
  assert.match(view.querySelector(".plan-details").textContent,/Required/);
  assert.doesNotMatch(view.textContent,/Do not render this attribute/);
  assert.match(view.querySelector('svg g[data-table-id="B"]').getAttribute("aria-label"),/1 recorded table pattern/);
  state.focusedTableId="B";state.expandedPartyKey="beta@B";
  const other=renderPlanWorkspace(state,callbacks);
  const effects=other.querySelector(".table-rule-effects");
  assert.equal(value(effects.querySelector(".rule-score-badge")),"-5 points");
  assert.equal(effects.querySelector(".rule-visual-row").dataset.ruleColor,"amber");
  assert.equal(effects.querySelector(".rule-score-badge").dataset.scoreSign,"negative");
  assert.ok(Array.from(other.querySelectorAll(".plan-details .rule-score-badge")).some(b=>value(b)==="-0.5 points"));
  d.window.close();
});

test("main plan score breakdown and compromises preserve exact signed API values and chosen visual identity",async()=>{
  const d=dom();
  const root=document.querySelector("#root");
  const app=createApp(root,{get:async path=>path==="/v2/plan/status-capabilities"?{
    optimal:{complete:true,printable:true,reviewable:false,retryable:false},
    feasible:{complete:true,printable:true,reviewable:false,retryable:false},
    infeasible:{complete:false,printable:false,reviewable:false,retryable:true},
    unknown:{complete:false,printable:false,reviewable:false,retryable:true},
    needs_review:{complete:false,printable:false,reviewable:true,retryable:true}
  }:[],post:async()=>({})});
  await app.ready;
  app.state.plan=plan;app.state.view="table";app.state.rules=rules;
  app.state.guests=plan.assignments.flatMap(a=>a.guest_ids.map((id,i)=>({id,name:a.guest_names[i],group_id:a.group_id,group_name:a.group_name,attributes:{}})));
  app.show("plan");
  const breakdown=root.querySelector(".score-breakdown");
  assert.ok(breakdown);assert.ok(breakdown.querySelector(".rule-score-legend"));
  const gains=breakdown.querySelector("[data-score-sign='positive']"),loss=breakdown.querySelector("[data-score-sign='negative']");
  assert.equal(value(gains),"+25 points");assert.equal(value(loss),"-2 points");
  assert.equal(value(breakdown.querySelector("[data-score-sign='zero']")),"0 points");
  assert.ok(Number(gains.dataset.scoreLevel)>Number(loss.dataset.scoreLevel));
  assert.equal(gains.closest("[data-rule-color]").dataset.ruleColor,"teal");
  assert.equal(gains.closest("[data-rule-color]").querySelector(".rule-icon").dataset.ruleIcon,"star");
  assert.match(root.textContent,/not a second deduction/);
  assert.match(root.textContent,/No assignment-specific score — see plan breakdown/);
  assert.doesNotMatch(root.textContent,/Do not render this attribute/);
  d.window.close();
});
