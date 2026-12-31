import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createApp } from "../../src/seating_optimizer/api/web/app.js";
import { openChunk, openAppearance } from "./rule-editor-helpers.mjs";
import { observedFields } from "../../src/seating_optimizer/api/web/v2-rules.js";
import { attributeValues, attributeVocabulary, normalizeTags, normalizeAttributeValue } from "../../src/seating_optimizer/api/web/attribute-vocabulary.js";

const gate = {scopes:["table","floor"],matches:["present","absent"],defaults:{property_scope:"table",property_match:"present"}};
const example={id:"required-floor-match",label:"Require a floor attribute",description:"Match a family to an actual floor attribute.",rule:{
  engine:"venue",mechanism:"property_need",enabled:false,mode:"hard",polarity:null,weight:null,
  criterion:{subject:"family",field:"",op:"==",value:null},property:"",property_scope:"floor",property_match:"present"
}};
const catalog=[
  {engine:"venue",mechanism:"property_need",modes:["hard","soft"],polarities:["penalty"],property_predicate:gate,presets:[example]},
  {engine:"venue",mechanism:"property_fit",modes:["soft"],polarities:["reward"],property_predicate:gate},
  {engine:"inter",mechanism:"criterion_pairs",modes:["hard","soft"],polarities:["reward","penalty"]},
];
const planPolicy={feasible:{complete:true,printable:true,reviewable:false,retryable:false}};

async function setup(post=async()=>({})){
  const dom=new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>",{url:"http://localhost/"});
  globalThis.window=dom.window;globalThis.document=dom.window.document;
  globalThis.btoa=value=>Buffer.from(value,"binary").toString("base64");
  const calls=[];
  const api={get:async path=>path==="/v2/rules/catalog"?catalog:planPolicy,
    post:async(path,payload)=>{calls.push({path,payload});return post(path,payload);}};
  const root=dom.window.document.querySelector("#root"),app=createApp(root,api);
  await app.ready;
  const $=selector=>root.querySelector(selector);
  const set=(selector,value)=>{
    const control=$(selector);assert.ok(control,selector);control.value=value;
    control.dispatchEvent(new dom.window.Event("change",{bubbles:true}));
  };
  const click=selector=>{const control=$(selector);assert.ok(control,selector);control.click();};
  return {dom,root,app,$,calls,set,click};
}
function seed(app){
  app.state.guests=[
    {id:"g1",name:"Alice",group_id:"001",group_name:"Green family",requires_chair:true,
      attributes:{needs:"Quiet, Aisle, quiet",language:"English, Greek","Age (years)":20,vegetarian:false}},
    {id:"g2",name:"Bob",group_id:"001",group_name:"Green family",requires_chair:true,
      attributes:{needs:"Quiet",language:"Greek","Age (years)":22}},
    {id:"g3",name:"Cleo",group_id:"1",group_name:"Blue family",requires_chair:true,
      attributes:{needs:"Window",language:"French","Age (years)":19}},
  ];
  app.state.zones=[{id:"ground",name:"Garden Hall",properties:["Quiet area","Noisy"]}];
  app.state.tables=[{id:"T1",zone_id:"ground",name:"Window table",capacity:10,properties:["Accessible","Window"]}];
}
function rule(h,mechanism,preset=""){
  h.app.show("rules");h.set("#new-rule-engine",mechanism==="criterion_pairs"?"inter":"venue");
  h.set("#new-rule-mechanism",mechanism);
  if(preset)h.set("#new-rule-preset",preset);
  h.click("#add-rule");
  return h.app.state.rules.at(-1);
}
async function until(predicate){
  for(let i=0;i<100;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,5));}
  throw Error("Missing expected attribute workflow state");
}

// Synthetic UI-only controls. Domain/solver tests independently verify these
// data primitives; a DOM mock is not proof of optimizer behavior.
test("shared vocabulary normalizes repeated tokens and preserves scalar values",()=>{
  assert.deepEqual(normalizeTags(" English, Greek,english,, "),["English","Greek"]);
  assert.equal(normalizeAttributeValue(" Quiet, Aisle,quiet,, "),"Quiet, Aisle");
  assert.deepEqual(attributeValues(false),[false]);
  assert.equal(normalizeAttributeValue(0),0);
  assert.deepEqual(normalizeTags([" Quiet, literal tag ","quiet, literal tag"]),["Quiet, literal tag"]);
  assert.deepEqual(attributeVocabulary({guests:[{attributes:{language:"Greek,English",age:10}}],
    tables:[{properties:["Accessible","english"]}],zones:[{properties:["Quiet"]}]}),["Accessible","english","Greek","Quiet"]);
});

test("family edit chooses stable group and combines existing tokens with new typed values",async()=>{
  const h=await setup();seed(h.app);h.app.show("import");
  h.app.state.plan={status:"feasible",assignments:[]};
  h.set("#guest-scope","family");h.set("#guest-attribute-target","001");
  h.set("#guest-attribute-field","needs");
  assert.match(h.$(".guest-attribute-values").textContent,/Mixed/);
  assert.ok([...h.$("#guest-attribute-values").options].some(o=>o.value==="Accessible"));
  h.set("#guest-attribute-value"," Quiet, Aisle, quiet,, ");
  h.set("#guest-attribute-known-value","Accessible");
  h.click("#apply-guest-attribute");
  assert.equal(h.app.state.guests[0].attributes.needs,"Quiet, Aisle, Accessible");
  assert.equal(h.app.state.guests[1].attributes.needs,"Quiet, Aisle, Accessible");
  assert.equal(h.app.state.guests[2].attributes.needs,"Window");
  assert.deepEqual(h.app.state.guests.map(g=>g.group_id),["001","001","1"]);
  assert.equal(h.app.state.planStale,true);
  assert.equal(h.app.projectProblem().guests[0].attributes.needs,"Quiet, Aisle, Accessible");
  assert.equal(h.app.state.rules.length,0,"attributes do not create or enable rules");
});

test("one-person edit preserves existing literal field identities and scalar types; clearing is explicit",async()=>{
  const h=await setup();seed(h.app);h.app.show("import");
  h.set("#guest-scope","guest");h.set("#guest-attribute-target","g1");
  h.set("#guest-attribute-field","age (years)");
  assert.equal(h.$("#guest-attribute-field").value,"Age (years)");
  assert.equal(h.$("#guest-attribute-value").value,"20");
  h.set("#guest-attribute-value","21");h.click("#apply-guest-attribute");
  assert.equal(h.app.state.guests[0].attributes["Age (years)"],21);
  assert.equal(h.app.state.guests[1].attributes["Age (years)"],22);
  h.set("#guest-attribute-field","vegetarian");assert.equal(h.$("#guest-attribute-value").value,"false");
  h.set("#guest-attribute-value","true");h.click("#apply-guest-attribute");
  assert.equal(h.app.state.guests[0].attributes.vegetarian,true);
  h.set("#guest-attribute-field","LANGUAGE");h.set("#guest-attribute-value",", ,");h.click("#apply-guest-attribute");
  assert.match(h.$("#notice").textContent,/Enter at least one value/);
  assert.equal(h.app.state.guests[0].attributes.language,"English, Greek");
  h.set("#guest-attribute-field","LANGUAGE");h.click("#clear-guest-attribute");
  assert.equal(Object.hasOwn(h.app.state.guests[0].attributes,"language"),false);
  assert.equal(h.app.state.guests[1].attributes.language,"Greek");
});

test("add named family members manually without inventing a rule or dropping a lap infant",async()=>{
  const h=await setup();
  h.set("#manual-guest-name","Ari");h.set("#manual-guest-family","__new_family__");
  h.set("#manual-family-name","Example family");h.click("#add-manual-guest");
  const family=h.app.state.guests[0].group_id;
  assert.ok(family.startsWith("manual-family-"));
  h.set("#manual-guest-name","Baby");h.set("#manual-guest-family",family);
  h.$("#manual-guest-chair").checked=false;h.click("#add-manual-guest");
  assert.deepEqual(h.app.state.guests.map(g=>g.group_id),[family,family]);
  assert.deepEqual(h.app.state.guests.map(g=>g.requires_chair),[true,false]);
  assert.notEqual(h.app.state.guests[0].id,h.app.state.guests[1].id);
  h.set("#guest-scope","family");h.set("#guest-attribute-target",family);
  h.set("#guest-attribute-field","language");h.set("#guest-attribute-value","Greek, English");h.click("#apply-guest-attribute");
  assert.equal(h.app.state.guests[1].attributes.language,"Greek, English");
  assert.equal(h.app.state.rules.length,0);
});

test("mapping preview shows normalized custom values, blocks effective-key collision, and does not erase current guests",async()=>{
  const preview={headers:["Guest Name","Party Size","Tags","needs","Zero","Flag"],
    mapping:{"Guest Name":"name","Party Size":"size",Tags:"attribute.needs"},
    sample_rows:[{"Guest Name":"Replacement","Party Size":1,Tags:" Quiet, Aisle,quiet,, ",needs:"Window",Zero:0,Flag:false}],issues:[]};
  const h=await setup(async(path,payload)=>path==="/v1/import/preview"?preview:{
    guests:[{id:"replacement",name:"Replacement",attributes:{needs:"Quiet, Aisle,quiet,,",other:"Window",Zero:0,Flag:false}}],
    rows_imported:1,issues:[],mapping:payload.mapping});
  seed(h.app);h.app.show("import");
  const bytes=new TextEncoder().encode("Guest Name,Party Size,Tags,needs,Zero,Flag\nReplacement,1,Quiet,Window,0,false\n");
  Object.defineProperty(h.$("#guest-file"),"files",{configurable:true,value:[{name:"fixture.csv",size:bytes.length,arrayBuffer:async()=>bytes.buffer}]});
  h.$("#guest-file").dispatchEvent(new h.dom.window.Event("change",{bubbles:true}));
  await until(()=>!!h.$("#map-tags"));
  assert.equal(h.app.state.guests.length,3,"header preview retains current committed list");
  const rows=[...h.root.querySelectorAll(".table-scroll tbody tr")];
  const tagRow=rows.find(row=>row.firstElementChild.textContent==="Tags");
  assert.match(tagRow.lastElementChild.textContent,/^Quiet, Aisle$/);
  assert.match(h.root.textContent,/Multiple columns mapped to attribute\.needs/);
  h.click("#preview-mapping");assert.match(h.$("#notice").textContent,/Resolve the duplicate/);
  h.set("#map-needs","custom");h.set("#custom-needs","other");h.click("#preview-mapping");
  await until(()=>h.$("#notice")?.textContent.includes("Preview confirmed"));
  assert.equal(h.app.state.guests[0].attributes.language,"English, Greek");
  h.click("#import-guests");await until(()=>h.app.state.guests[0]?.id==="replacement");
  assert.deepEqual(h.app.state.guests[0].attributes,{needs:"Quiet, Aisle",other:"Window",Zero:0,Flag:false});
});

test("observed rule values flatten known multi-values and expose literal family aggregates",()=>{
  const guests=[{name:"A",group_id:"family",attributes:{needs:" Quiet, Aisle,quiet", "Age years":25, code:"1,2"}},
    {name:"B",group_id:"family",attributes:{needs:"quiet", "Age years":22}}];
  const fields=new Map(observedFields(guests).map(f=>[f.field,f]));
  assert.deepEqual(fields.get("needs").values,["Aisle","Quiet"]);
  assert.deepEqual(fields.get("any_tag(needs)").values,["Aisle","Quiet"]);
  assert.equal(fields.get("any_tag(needs)").family,true);
  assert.equal(fields.get("min(Age years)").numeric,true);
  assert.equal(fields.get("code").numeric,false);
});

test("catalog example is explicit inactive rule data; family attribute, floor predicate and exact family are editable",async()=>{
  const h=await setup();seed(h.app);h.app.show("rules");
  h.set("#new-rule-engine","venue");h.set("#new-rule-mechanism","property_need");h.set("#new-rule-preset",example.id);
  assert.equal(h.app.state.rules.length,0,"choosing an example is not creation");
  h.click("#add-rule");
  const r=h.app.state.rules[0];
  assert.equal(r.name,example.label);
  assert.equal(r.enabled,false);assert.equal(r.color,"auto");assert.equal(r.icon,"auto");
  assert.equal(r.property_scope,"floor");assert.equal(r.property_match,"present");
  openChunk(h.root,0,"who");
  h.set("#criterion-field","any_tag(needs)");
  assert.equal(h.$("#criterion-value").value,"null");
  assert.deepEqual([...h.$("#criterion-value").options].map(option=>JSON.parse(option.value)),[null,"Aisle","Quiet","Window"]);
  h.set("#criterion-value",JSON.stringify("Quiet"));
  openChunk(h.root,0,"where");
  h.set("#rule-property","Quiet area");
  assert.match(h.$(".rule-summary").textContent,/Families.*Quiet.*must sit on floors with Quiet area/i);
  h.set("#rule-property-match","absent");
  assert.match(h.$(".rule-summary").textContent,/must sit on floors without Quiet area/i);
  h.set("#rule-property-custom","New attribute");
  assert.equal(r.property,"New attribute");assert.equal(r.enabled,false);
  assert.match(h.root.textContent,/absence condition is satisfied everywhere/);
  openChunk(h.root,0,"who");
  h.set("#criterion-match-mode","family");h.set("#criterion-party","001");
  assert.deepEqual(r.criterion,{subject:"guest",field:"party",op:"==",value:"001"});
  assert.match(h.$(".rule-summary").textContent,/Green family.*floors without New attribute/i);
  assert.equal(h.$("#rule-enabled-0").checked,false);
  assert.equal(h.$("#rule-enabled-0").disabled,false,"negative condition is valid even with no current tagged floors");
});

test("rule appearance and description are editable labels and score signs stay visible",async()=>{
  const h=await setup();seed(h.app);
  const r=rule(h,"property_need");openChunk(h.root,0,"who");
  h.set("#criterion-field","any_tag(needs)");h.set("#criterion-value",JSON.stringify("Window"));
  openChunk(h.root,0,"where");
  h.set("#rule-property","Accessible");
  h.click("#rule-enabled-0");assert.equal(r.enabled,true);
  h.app.state.plan={status:"feasible",score_breakdown:[{rule_id:r.id,points:-5}],total_score:-5};
  h.app.state.planStale=false;
  h.app.render();
  const current=h.app.state.plan;
  openAppearance(h.root,0);h.set("#rule-color-0","rose");
  openAppearance(h.root,0);h.set("#rule-icon-0","avoid");
  openAppearance(h.root,0);h.set("#rule-description-0","Keep these guests away from conflicting attributes.");
  const card=h.$(".rule-accordion");
  assert.equal(card.dataset.ruleColor,"rose");assert.equal(card.dataset.ruleIcon,"avoid");
  assert.equal(r.description,"Keep these guests away from conflicting attributes.");
  assert.ok(h.$(".rule-card-icon svg"));
  assert.doesNotMatch(card.querySelector(".rule-accordion-head").textContent,/Keep these guests/,
    "description remains editable without cluttering the sentence");
  assert.equal(h.$("#rule-description-0").value,r.description);
  assert.equal(h.$(".rule-result-points").textContent,"Result: -5 pts");
  assert.equal(h.$(".rule-result-points .rule-score-badge").dataset.scoreSign,"negative");
  assert.equal(h.app.state.plan,current,"appearance edits do not invalidate the current seating result");
  assert.equal(h.app.state.planStale,false);
  const search=h.$("#rule-search");search.value="away from conflicting attributes";
  search.dispatchEvent(new h.dom.window.Event("input",{bubbles:true}));
  assert.equal(h.root.querySelectorAll(".rule-accordion").length,1,"descriptions are searchable");
  const rerenderedSearch=h.$("#rule-search");rerenderedSearch.value="nonsense no match";
  rerenderedSearch.dispatchEvent(new h.dom.window.Event("input",{bubbles:true}));
  assert.equal(h.root.querySelectorAll(".rule-accordion").length,0,"active filtering is not ignored");
});

test("saved party comparisons remain exact and reward scope follows actual portions",async()=>{
  const h=await setup();seed(h.app);
  const r=rule(h,"property_fit");
  openChunk(h.root,0,"who");
  h.set("#criterion-match-mode","family");h.set("#criterion-party","001");
  assert.match(h.$(".criteria-editor").textContent,/reward once.*any occupied portion/i);
  assert.deepEqual(r.criterion,{subject:"guest",field:"party",op:"==",value:"001"});
  // Older config/API rules can carry literal inequality or membership. Do
  // not collapse a non-equality into a single-family equality on rendering.
  r.criterion={subject:"guest",field:"party",op:"!=",value:"001"};
  h.app.render();
  assert.equal(h.$("#criterion-match-mode").value,"saved");
  assert.equal(h.$("#criterion-op").value,"!=");
  assert.deepEqual([...h.$("#criterion-value").options].slice(1).map(o=>JSON.parse(o.value)),["001","1"]);
  assert.match(h.$(".rule-summary").textContent,/Family is not Green family/);
  h.set("#criterion-op","in");
  assert.deepEqual(r.criterion,{subject:"guest",field:"party",op:"in",value:["001"]});
  const options=[...h.root.querySelectorAll(".value-set .check-inline")];
  const blue=options.find(option=>option.textContent==="Blue family");
  assert.ok(blue);blue.querySelector("input").click();
  assert.deepEqual(r.criterion.value,["001","1"]);
  assert.match(h.$(".rule-summary").textContent,/Family is one of Green family, Blue family/);
  assert.equal(r.enabled,false);
});

test("legacy small-group marker and literal comma-containing place attribute reflect actual conditions",async()=>{
  const h=await setup();seed(h.app);
  h.app.state.tables[0].properties.push("SMALL_GROUP_PRIORITY","Quiet, Aisle");
  const r=rule(h,"property_need");
  openChunk(h.root,0,"where");
  assert.ok(![...h.$("#rule-property").options].some(o=>o.value==="SMALL_GROUP_PRIORITY"));
  h.set("#rule-property-custom","SMALL_GROUP_PRIORITY");
  assert.equal(r.property,"SMALL_GROUP_PRIORITY");
  assert.match(h.root.textContent,/Small-party priority is the existing table marker/);
  assert.match(h.root.textContent,/No table currently has this attribute/);
  h.app.state.tables[0].small_group_priority=true;
  h.app.render();
  assert.doesNotMatch(h.root.textContent,/No table currently has this attribute/);
  assert.match(h.$(".rule-summary").textContent,/Small-party priority \(legacy marker\)/);
  h.set("#rule-property-custom","Quiet, Aisle");
  assert.equal(r.property,"Quiet, Aisle");
});
