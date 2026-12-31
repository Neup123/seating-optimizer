import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { openChunk, openAppearance } from "./rule-editor-helpers.mjs";
import { createApp, createGateway, friendlyApiError } from "../../src/seating_optimizer/api/web/app.js";

const catalog = [
  {engine:"intra",mechanism:"split_term",modes:["soft"],polarities:["penalty"]},
  {engine:"intra",mechanism:"own_attribute_grouping",modes:["soft","hard"],polarities:["reward","penalty"]},
  {engine:"inter",mechanism:"pair_relation",modes:["hard","soft"],polarities:["reward","penalty"]},
  {engine:"inter",mechanism:"criterion_pairs",modes:["hard","soft"],polarities:["reward","penalty"]},
  {engine:"inter",mechanism:"table_pattern",modes:["soft"],polarities:["reward","penalty"]},
  {engine:"inter",mechanism:"companionship",modes:["soft"],polarities:["penalty"]},
  {engine:"venue",mechanism:"placement_by_criterion",modes:["hard","soft"],polarities:["reward"]},
  {engine:"venue",mechanism:"tiered_placement",modes:["staged"],polarities:[]},
  {engine:"venue",mechanism:"property_need",modes:["hard","soft"],polarities:["penalty"]},
  {engine:"venue",mechanism:"holes_term",modes:["soft"],polarities:["penalty"]},
  {engine:"venue",mechanism:"property_fit",modes:["soft"],polarities:["reward"]},
  {engine:"venue",mechanism:"locked_assignment",modes:["hard"],polarities:[]},
  {engine:"stage",mechanism:"priority_mark",modes:["mark"],polarities:[]}
];
const planStatusPolicy = {
  optimal: {complete:true,printable:true,reviewable:false,retryable:false},
  feasible: {complete:true,printable:true,reviewable:false,retryable:false},
  infeasible: {complete:false,printable:false,reviewable:false,retryable:true},
  unknown: {complete:false,printable:false,reviewable:false,retryable:true},
  needs_review: {complete:false,printable:false,reviewable:true,retryable:true},
};
const layout = { floors: [
  { zone_id: "ground", width: 400, height: 300, tables: [
    { table_id: "G1", x: 20, y: 20, width: 160, height: 140, shape: "rectangle" }
  ] }
]};
const plan = {
  session_id: "test", status: "feasible", total_score: 8, solve_seconds: 0.1,
  layout, score_breakdown: [{ rule_id: "lang", points: 8 }],
  tables: [{ table_id: "G1", zone_id: "ground", capacity: 4, occupied: 2, empty_seats: 2 }],
  assignments: [{ group_id: "family-one", table_id: "G1", guest_ids: ["g1", "g2"],
    guest_names: ["Alice", "Bob"], points: 8,
    reasons: [{ rule_id: "lang", description: "Shares language at this table.", points: 8 }] }],
  compromises: [{ rule_id: "fill", description: "Table G1 has two empty chairs.", lost_points: 2 }],
  conflicting_constraints: [], message: "All hard constraints satisfied."
};
function setValue(node, value, window) {
  assert.ok(node, "Expected element");
  node.value = value;
  node.dispatchEvent(new window.Event("change", { bubbles: true }));
}
function click(node) {
  assert.ok(node, "Expected clickable element");
  node.click();
}
async function until(fn, message = "Condition never satisfied") {
  for (let index = 0; index < 100; index++) {
    if (fn()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw Error(message);
}
async function setup(handler = async () => ({}), stored = {}) {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>",
    { url: "http://localhost/" });
  for (const [key, value] of Object.entries(stored)) dom.window.localStorage.setItem(key, value);
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  globalThis.btoa = value => Buffer.from(value, "binary").toString("base64");
  dom.window.URL.createObjectURL = () => "blob:test/print";
  dom.window.URL.revokeObjectURL = () => {};
  globalThis.URL = dom.window.URL;
  globalThis.Blob = dom.window.Blob;
  const calls = [];
  const api = {
    get: async path => { calls.push([path,"GET"]); return path === "/v2/rules/catalog" ? catalog :
        path === "/v2/plan/status-capabilities" ? planStatusPolicy : handler(path); },
    post: async (path, payload, responseType) => {
      calls.push([path, payload, responseType]);
      return handler(path, payload, responseType);
    },
  };
  const root = dom.window.document.querySelector("#root");
  const app = createApp(root, api);
  await app.ready;
  return { dom, root, app, calls, api, storage: dom.window.localStorage, $: selector => root.querySelector(selector),
    $$: selector => Array.from(root.querySelectorAll(selector)) };
}
function upload(element, name, bytes, window) {
  const file = { name, size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(
    bytes.byteOffset, bytes.byteOffset + bytes.byteLength
  ) };
  Object.defineProperty(element, "files", { configurable: true, value: [file] });
  element.dispatchEvent(new window.Event("change", { bubbles: true }));
}

test("guest import shows detected headers, lets owner override mapping, and never accepts malformed registrations", async () => {
  let bad = true;
  const preview = {
    headers: ["Participant","Count","Language"], mapping: { Participant: "name", Count: "size", Language: "attribute.language" },
    detected_mapping: { Participant: "name", Count: "size", Language: "attribute.language" },
    sample_rows: [{ Participant: "Alice", Count: "2", Language: "English" }],
    rows_seen: 2, targets: ["name","size","attribute.language"], issues: []
  };
  const { dom, app, calls, $, root } = await setup(async (path, payload) => {
    if (path === "/v1/import/preview") return preview;
    if (path === "/v1/import") return bad ? {
      guests: [], mapping: payload.mapping, rows_seen: 2, rows_imported: 1,
      issues: [{ row: 3, column: "size", severity: "error", message: "Invalid or missing group size" },
               { row: 2, column: "name", severity: "error", message: "Duplicate registration name" }]
    } : { guests: [{ id: "g1", name: "Alice", group_id: "family", attributes: {} }],
           mapping: payload.mapping, rows_seen: 1, rows_imported: 1, issues: [] };
    return {};
  });
  upload($("#guest-file"), "guests.csv", new TextEncoder().encode("Participant,Count,Language\nAlice,2,English\n"), dom.window);
  await until(() => !!$("#map-participant"));
  assert.equal($("#map-participant").value, "name");
  assert.match(root.textContent, /Spreadsheet sample/);
  assert.match($("#guest-file-trigger").textContent, /Choose guest file/);
  assert.equal($("#preview-mapping").textContent, "Confirm preview");
  assert.equal($("#import-guests").textContent, "Import guests");
  click($("#import-guests"));
  await until(() => root.textContent.includes("Confirm the preview before importing."));
  assert.equal(calls.filter(([path]) => path === "/v1/import").length, 0);
  setValue($("#map-count"), "group_id", dom.window);
  click($("#preview-mapping"));
  await until(() => root.textContent.includes("Import blocked: Map a column to Party size"));
  setValue($("#map-count"), "size", dom.window);
  click($("#preview-mapping"));
  await until(() => root.textContent.includes("Preview confirmed. You can now import the guests."));
  click($("#import-guests"));
  await until(() => root.textContent.includes("Import blocked"));
  assert.equal(app.state.guests.length, 0);
  assert.match(root.textContent, /Duplicate registration name/);
  assert.match(root.textContent, /Invalid or missing group size/);
  bad = false;
  click($("#import-guests"));
  await until(() => app.state.guests.length === 1);
  assert.equal(app.state.guests[0].name, "Alice");
  const req = calls.filter(([path]) => path === "/v1/import").at(-1)[1];
  assert.deepEqual(req.header_aliases, {});
  assert.equal(req.mapping.Count, "size");
});


test("Group name is available as an import mapping target and sent to the API", async () => {
  const preview = {
    headers: ["Guest Name", "Party Size", "Group ID", "Household Title"],
    mapping: { "Guest Name": "name", "Party Size": "size", "Group ID": "group_id" },
    detected_mapping: { "Guest Name": "name", "Party Size": "size", "Group ID": "group_id" },
    sample_rows: [{ "Guest Name": "Alice Green", "Party Size": "1",
      "Group ID": "greens", "Household Title": "The Greens" }],
    rows_seen: 2, targets: ["name", "size", "group_id", "group_name"], issues: []
  };
  const { dom, $, calls, app } = await setup(async (path, payload) => {
    if (path === "/v1/import/preview") return preview;
    if (path === "/v1/import") return {
      guests: [{ id: "a", name: "Alice Green", group_id: "greens", group_name: "The Greens",
        attributes: {} }], mapping: payload.mapping, rows_seen: 2, rows_imported: 2, issues: []
    };
    return {};
  });
  upload($("#guest-file"), "greens.csv",
    new TextEncoder().encode("Guest Name,Party Size,Group ID,Household Title\nAlice Green,1,greens,The Greens\n"),
    dom.window);
  await until(() => !!$("#map-household-title"));
  const picker = $("#map-household-title");
  assert.ok(Array.from(picker.options).some(o =>
    o.value === "group_name" && o.textContent === "Group name"));
  setValue(picker, "group_name", dom.window);
  click($("#preview-mapping"));
  await until(() => $("#notice")?.textContent.includes("Preview confirmed."));
  click($("#import-guests"));
  await until(() => app.state.guests.length === 1);
  const importCall = calls.filter(([path]) => path === "/v1/import").at(-1)[1];
  assert.equal(importCall.mapping["Household Title"], "group_name");
  assert.equal(app.state.guests[0].group_name, "The Greens");
});


// Phase 3 replaces the retired v1 shape tests with v2 engine/mechanism assertions.
// Headless API contract tests still cover the legacy migration endpoints.
function seed(app) {
  app.state.guests = [
    {id:"g1",name:"Alice",group_id:"family-one",group_name:"Family One",attributes:{language:"English",age:74,mobility:"wheelchair"}},
    {id:"g2",name:"Bob",group_id:"family-one",group_name:"Family One",attributes:{language:"English",age:12,mobility:"mobile"}},
    {id:"g3",name:"Carol",group_id:"family-two",group_name:"Family Two",attributes:{language:"Greek",age:38,mobility:"mobile"}}
  ];
  app.state.zones = [{id:"ground",name:"Ground floor"},{id:"upper",name:"Upper floor"}];
  app.state.tables = [
    {id:"G1",zone_id:"ground",capacity:4,properties:["accessible","quiet_corner"]},
    {id:"U1",zone_id:"upper",capacity:4,properties:["near_window"]}
  ];
  app.state.layout = layout;
}
function chooseMechanism(app,$,dom,engine,mechanism) {
  app.show("rules");
  setValue($("#new-rule-engine"),engine,dom.window);
  setValue($("#new-rule-mechanism"),mechanism,dom.window);
  click($("#add-rule"));
}
test("new rule builder groups the engine registry by operator-facing categories without a legacy shape selector",async()=>{
  const {app,dom,$,$$}=await setup();
  seed(app);app.show("rules");
  assert.equal($("#new-rule-shape"),null);
  assert.equal($("#rule-id-0"),null);
  const engines=[...$("#new-rule-engine").options].map(o=>o.value);
  assert.deepEqual(engines,["intra","inter","table","venue","stage"]);
  chooseMechanism(app,$,dom,"intra","split_term");
  assert.equal(app.state.rules.length,1);
  assert.deepEqual([app.state.rules[0].engine,app.state.rules[0].mechanism,app.state.rules[0].weight],
    ["intra","split_term",5]);
  assert.match($(".rule-accordion-head").textContent,/Keep a family together/);
  assert.equal($$(".rule-accordion").length,1);
  assert.equal($$(".rule-accordion-body").length,1);
  assert.equal(app.state.rules[0].enabled,false);
  assert.equal($("#rule-enabled-0").checked,false);
});
test("all thirteen generic mechanisms are instances rather than retired closed shapes",async()=>{
  const {app,dom,$,$$}=await setup();seed(app);
  for(const spec of catalog)chooseMechanism(app,$,dom,
    spec.mechanism==="table_pattern"?"table":spec.engine,spec.mechanism);
  assert.equal(app.state.rules.length,catalog.length);
  assert.equal($$(".rule-accordion").length,catalog.length);
  assert.equal($$(".rule-accordion-body").length,1);
  assert.equal(app.state.rules.some(rule=>rule.shape==="capacity"),false);
  assert.equal(app.state.rules.some(rule=>Object.hasOwn(rule,"shape")),false);
  assert.ok(app.state.rules.every(rule=>rule.id.startsWith("rule-")));
  assert.ok(app.state.rules.every(rule=>rule.enabled===false));
  assert.deepEqual(app.state.rules.map(({engine,mechanism})=>({engine,mechanism})),
    catalog.map(({engine,mechanism})=>({engine,mechanism})));
  const generated=new Set(app.state.rules.map(rule=>rule.id));
  assert.equal(generated.size,catalog.length);
});
test("soft weights use the 1/5/25 ladder and advanced authored number; no weight on hard rules",async()=>{
  const {app,dom,$,root}=await setup();seed(app);
  chooseMechanism(app,$,dom,"inter","criterion_pairs");
  openChunk(root,0,"strength");
  const weight=$("#rule-weight-0");
  assert.deepEqual([...weight.options].slice(0,3).map(o=>o.value),["1","5","25"]);
  setValue(weight,"25",dom.window);
  assert.equal(app.state.rules[0].weight,25);
  const points=$("#rule-custom-points-0");
  const advanced=points.closest("details");advanced.open=true;
  setValue(points,"42",dom.window);
  assert.equal(app.state.rules[0].weight,42);
  setValue($("#rule-mode-0"),"hard",dom.window);
  assert.equal(app.state.rules[0].weight,null);
  assert.equal(app.state.rules[0].mode,"hard");
});
test("criterion field and value controls come from imported guest attributes and family aggregates",async()=>{
  const {app,dom,$}=await setup();seed(app);
  chooseMechanism(app,$,dom,"venue","placement_by_criterion");
  const fields=[...$("#criterion-field").options].map(o=>o.value);
  for(const field of ["language","mobility","age","party_size","min(age)","max(age)","any(age)","youngest_age(family)"])
    assert.ok(fields.includes(field),"missing "+field);
  setValue($("#criterion-field"),"language",dom.window);
  assert.deepEqual([...$("#criterion-value").options].map(o=>JSON.parse(o.value)),[null,"English","Greek"]);
  setValue($("#criterion-value"),JSON.stringify("Greek"),dom.window);
  assert.deepEqual(app.state.rules[0].criterion,{subject:"guest",field:"language",op:"==",value:"Greek"});
  setValue($("#criterion-field"),"youngest_age(family)",dom.window);
  setValue($("#criterion-op"),"<",dom.window);
  assert.equal(app.state.rules[0].criterion.subject,"family");
  assert.equal(app.state.rules[0].criterion.op,"<");
});
test("rule card shows its name; delete lives in the editor and requires confirmation",async()=>{
  const {app,dom,$,root}=await setup();seed(app);
  chooseMechanism(app,$,dom,"venue","holes_term");
  openAppearance(root,0);
  const name=$(".rule-appearance input[aria-label='Name']");
  setValue(name,"Avoid gaps",dom.window);
  assert.match(root.textContent,/Avoid gaps/);
  assert.equal($(".rule-accordion-head").textContent.includes("rule-1"),false);
  assert.equal($(".rule-accordion-head #delete-rule-0"),null);
  assert.equal($("#delete-rule-0").getAttribute("aria-label"),"Remove Avoid gaps");
  const checkbox=$("#rule-enabled-0");
  checkbox.checked=false;checkbox.dispatchEvent(new dom.window.Event("change",{bubbles:true}));
  assert.equal(app.state.rules[0].enabled,false);
  click($("#delete-rule-0"));
  assert.equal(app.state.rules.length,1);
  assert.ok($("#confirm-rule-delete-0"),"Removing a rule requires confirmation");
  click($("#confirm-rule-delete-0"));
  assert.equal(app.state.rules.length,0);
});
test("priority mark is mode mark and tiered preferences use same accordion workflow",async()=>{
  const {app,dom,$,$$,root}=await setup();seed(app);
  chooseMechanism(app,$,dom,"stage","priority_mark");
  assert.equal(app.state.rules[0].mode,"mark");
  assert.equal(app.state.rules[0].weight,null);
  assert.equal(app.state.rules[0].grade,1);
  setValue($("#new-rule-engine"),"venue",dom.window);
  setValue($("#new-rule-mechanism"),"tiered_placement",dom.window);
  click($("#add-rule"));
  assert.equal(app.state.rules[1].mode,"staged");
  openChunk(root,1,"where");
  assert.equal($$(".tier-row").length,1);
  click($('[aria-label="Add placement tier"]'));
  assert.equal(app.state.rules[1].tiers.length,2);
  click($('[aria-label="Move tier up"]'));
  assert.equal(app.state.rules[1].tiers.length,2);
});
test("table pattern count clauses are data, and count() accepts a nested criterion",async()=>{
  const {app,dom,$}=await setup();seed(app);
  chooseMechanism(app,$,dom,"table","table_pattern");
  assert.equal(app.state.rules[0].conditions[0].fact,"empty_seats");
  click($('[aria-label="Add table condition"]'));
  assert.equal(app.state.rules[0].conditions.length,2);
  const fact=$(".rule-fields .control-row select");
  setValue(fact,"count",dom.window);
  assert.equal(app.state.rules[0].conditions[0].fact,"count");
  assert.equal(app.state.rules[0].conditions[0].criterion.subject,"guest");
  assert.ok($("#criterion-field"));
});
test("old table-pattern builder selection is restored as table composition and toggle notices match actual activity",async()=>{
  const {app,dom,$}=await setup();seed(app);
  // Previously persisted builder selection used the server engine.
  app.state.ruleEngine="inter";app.state.ruleMechanism="table_pattern";
  app.show("rules");
  assert.equal($("#new-rule-engine").value,"table");
  assert.equal($("#new-rule-mechanism").value,"table_pattern");
  click($("#add-rule"));
  assert.equal(app.state.rules[0].engine,"inter");
  assert.equal(app.state.rules[0].mechanism,"table_pattern");
  assert.equal(app.state.rules[0].enabled,false);
  assert.equal($("#rule-enabled-0").checked,false);
  assert.match($(".rules-list .pill").textContent,/^0 active · 1 inactive$/);
  assert.match($("#notice").textContent,/Added inactive draft: Table occupancy pattern/);
  assert.equal($(".rule-accordion-head .badge").textContent,"Table composition");
  assert.equal($("#new-rule-engine").value,"table");
  assert.equal($("#new-rule-mechanism").value,"table_pattern");
  click($("#rule-enabled-0"));
  assert.equal(app.state.rules[0].enabled,true);
  assert.match($(".rules-list .pill").textContent,/^1 active · 0 inactive$/);
  assert.equal($("#notice").textContent,"Enabled Table occupancy pattern.");
  click($("#rule-enabled-0"));
  assert.equal(app.state.rules[0].enabled,false);
  assert.match($(".rules-list .pill").textContent,/^0 active · 1 inactive$/);
  assert.equal($("#notice").textContent,"Disabled Table occupancy pattern.");
  setValue($("#new-rule-engine"),"inter",dom.window);
  assert.equal($("#new-rule-engine").value,"inter");
  assert.ok(![...$("#new-rule-mechanism").options].some(o=>o.value==="table_pattern"));
});
test("table property vocabulary is shared between rules and the venue editor",async()=>{
  const {app,dom,$,root}=await setup();seed(app);
  chooseMechanism(app,$,dom,"venue","property_need");
  openChunk(root,0,"where");
  const properties=[...$("#rule-property").options].map(o=>o.value);
  assert.deepEqual(properties,["","accessible","near_window","quiet_corner"]);
  setValue($("#rule-property"),"quiet_corner",dom.window);
  assert.equal(app.state.rules[0].property,"quiet_corner");
  app.show("map");
  assert.ok($(".property-picker"));
  assert.ok([...$(".property-picker").querySelectorAll("span")].some(x=>x.textContent==="quiet_corner"));
});
test("automatically generated floor ID is never a user editable field",async()=>{
  const {app,$}=await setup();app.show("map");
  const form=$("#floor-form");
  assert.ok(form);
  assert.equal(form.querySelector('[name="id"]'),null);
  form.querySelector('[name="name"]').value="Balcony";
  click($("#add-floor"));
  assert.equal(app.state.zones.length,1);
  assert.equal(app.state.zones[0].id,"floor-1");
  assert.equal(app.state.zones[0].name,"Balcony");
});
test("map keyboard arrow move is equivalent to drag and persists local geometry",async()=>{
  const {app,dom,$}=await setup();seed(app);app.show("map");
  const before=app.state.layout.floors[0].tables[0].x;
  const target=$('#map-editor-svg [data-table-id="G1"]');
  assert.equal(target.getAttribute("tabindex"),"0");
  target.dispatchEvent(new dom.window.KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}));
  await until(()=>app.state.layout.floors[0].tables[0].x===before+5);
});
test("v2 solves include data-model rule instances, show skeleton and fetch view from server",async()=>{
  let finish;
  const {app,$,calls,root}=await setup(async path=>{
    if(path==="/v2/solve")return new Promise(resolve=>{finish=resolve});
    return {};
  });
  seed(app);
  app.show("plan");click($("#solve-plan"));
  assert.ok($(".solve-progress"),"Progress skeleton appears while solver runs");
  assert.equal(app.state.solving,true);
  assert.equal(calls.find(([p])=>p==="/v2/solve")?.[0],"/v2/solve");
  finish(plan);
  await until(()=>!!$(".plan-entry"));
  assert.equal(app.state.solving,false);
  assert.match(root.textContent,/Solution · FEASIBLE/);
  assert.equal($("#view-json"),null);
  assert.ok($("#download-json"));
});
test("v2 plan infeasible state names operator rule and offers edit link",async()=>{
  const {app,$}=await setup();seed(app);
  app.state.rules=[{id:"rule-1",name:"Seniors only downstairs",engine:"venue",
    mechanism:"placement_by_criterion",mode:"hard",weight:null,polarity:null,enabled:true,
    criterion:{subject:"guest",field:"age",op:">=",value:65},zones:["ground"]}];
  app.state.plan={...plan,status:"infeasible",message:"No valid layout",conflicting_constraints:["rule:rule-1 violated"]};
  app.show("plan");
  assert.match($(".conflict-row").textContent,/Seniors only downstairs/);
  assert.doesNotMatch($(".conflict-row > span").textContent,/rule-1/);
  assert.match($(".rule-diagnostics").textContent,/rule:rule-1/);
  click($(".conflict-row button"));
  assert.equal(app.state.screen,"rules");
  assert.ok($(".rule-accordion-body"));
});
test("selection is a checkbox state, clear has a back action, and summary counts people and tables",async()=>{
  const {app,$,root}=await setup();seed(app);app.state.plan=plan;app.show("plan");
  const box=$('.plan-check input[type="checkbox"]');
  assert.ok(box);
  box.click();
  assert.ok($("#plan-selection"));
  assert.match($("#plan-selection").textContent,/2 people · 1 table affected/);
  assert.equal($("#clear-plan-selection").title,"Clear selection");
  click($("#clear-plan-selection"));
  assert.equal($("#plan-selection"),null);
  assert.ok(root.querySelector('.plan-check input[type="checkbox"]'));
});
test("print format switches use server HTML/PDF and plan JSON has a separate export button",async()=>{
  const {app,$,calls}=await setup(async (path,payload,type)=>{
    if(path.includes("/html"))return '<html><body><table><tr><td>Family One</td></tr></table></body></html>';
    if(path.includes("floor-map/pdf"))return new Blob(["%PDF"],{type:"application/pdf"});
    if(path==="/v2/exports/json")return plan;
    return {};
  });
  seed(app);app.state.plan=plan;app.show("plan");click($("#view-print"));
  await until(()=>!!$("#list-preview"));
  assert.ok(calls.some(([p])=>p.includes("/v2/exports/table-list/html")));
  assert.equal($("#view-json"),null);
  assert.ok($("#download-json"));
});
test("no unseating occurs on shortage until the operator explicitly chooses",async()=>{
  const {app,$}=await setup();seed(app);
  app.state.plan={...plan,status:"infeasible",message:"Too many people — short by 1",
    unseated_reasons:[{group_id:"family-two",group_name:"Family Two",guest_ids:["g3"],
      reason:"lack_of_space",status:"pending",description:"Short by one chair"}]};
  app.show("plan");
  assert.equal(app.state.manualInstructions.length,0);
  assert.ok($("#overflow-choice"));
  assert.ok($("#confirm-unseat"));
  assert.match($("#nav-plan").textContent,/Seating plan/);
});
test("generic headless move preview receives v2 rule data and only apply commits the option",async()=>{
  let observedInstruction;
  const {app,$,calls}=await setup(async (path,payload)=>{
    if(path==="/v2/reassign/options") {
      observedInstruction=payload.instruction;
      const changed={...plan,manual_instructions:[payload.instruction]};
      return {status:"available",options:[{id:"v2-option-1",title:"Move to another table",
        kind:"solver-checked",score_delta:-1,movements:[
          {group_id:"family-one",party_name:"Family One",before:["G1"],after:["U1"],people:2}],
        soft_rule_warnings:[],plan:changed}],blockers:[]};
    }
    return {};
  });
  seed(app);app.state.plan=plan;app.show("plan");
  const party=$('.plan-check input[type="checkbox"]');party.click();
  click($("#intent-move-to"));
  await until(()=>!!$("#find-reassign-options"));
  click($("#find-reassign-options"));
  await until(()=>!!$("#apply-v2-option-1"));
  assert.equal(calls.filter(([p])=>p==="/v2/reassign/options").length,1);
  assert.equal(app.state.manualInstructions.length,0);
  click($("#apply-v2-option-1"));
  assert.equal(app.state.manualInstructions[0].id,observedInstruction.id);
});
test("v2 session saves and reloads with instances, while preserving named template storage",async()=>{
  const {app,dom,$,storage}=await setup();seed(app);
  chooseMechanism(app,$,dom,"venue","holes_term");
  const stored=storage.getItem("seating-optimizer:session:v2");
  assert.ok(stored);
  assert.equal(JSON.parse(stored).version,2);
  assert.equal(JSON.parse(stored).data.rules[0].mechanism,"holes_term");
  const fresh=await setup(async()=>({}),{"seating-optimizer:session:v2":stored});
  assert.equal(fresh.app.state.rules.length,1);
  assert.equal(fresh.app.state.rules[0].name,"Avoid empty seats");
});
test("errors remain actionable and retry is kept on failed generic solve",async()=>{
  const {app,$}=await setup(async path=>{
    if(path==="/v2/solve")throw Error("Server returned 503");
    return {};
  });
  seed(app);app.show("plan");click($("#solve-plan"));
  await until(()=>!!$("#retry-action"));
  assert.match($("#notice").textContent,/503/);
  assert.equal(app.state.guests.length,3);
});


test("F1/U14: 43 guests, seven tables and six migrated rules show the +6 named plan-wide score", async () => {
  const {app,root,$}=await setup();
  const hebrew = {id:"hebrew-upper-preference",name:"",engine:"venue",
    mechanism:"placement_by_criterion",mode:"soft",weight:2,polarity:"reward",
    criterion:{subject:"guest",field:"language",op:"==",value:"Hebrew"},zones:["upper"]};
  app.state.rules=[hebrew,
    ...["split_term","holes_term","property_need","priority_mark","companionship"]
      .map((mechanism,index)=>({id:"migrated-"+index,name:"",engine:"venue",mechanism,
        mode:"soft",weight:1,enabled:true}))];
  const guests=Array.from({length:43},(_,i)=>({id:"p"+i,name:i<3?"India Family ("+(i+1)+"/3)":"Guest "+i,
    group_id:i<3?"india":"visitor-"+i,group_name:i<3?"India Family":"Visitor "+i,
    attributes:{language:i<3?"Hebrew":"English"}}));
  app.state.guests=guests;
  const tables=["B1","A1","A2","A3","A4","A5","A6"].map((id,i)=>({
    table_id:id,zone_id:i===0?"upper":"ground",capacity:10,occupied:i===0?3:7,
    empty_seats:i===0?7:3
  }));
  app.state.plan={...plan,total_score:6,
    score_breakdown:[{rule_id:"hebrew-upper-preference",points:6}],
    tables,assignments:[{group_id:"india",group_name:"India Family",table_id:"B1",
      guest_ids:["p0","p1","p2"],guest_names:["India Family (1/3)","India Family (2/3)","India Family (3/3)"],
      points:0,reasons:[{rule_id:"capacity",description:"Within chair capacity",points:0}]}]};
  app.show("plan");
  assert.equal(app.state.guests.length,43);
  assert.equal(app.state.tables.length,0); // Seven tables are API plan facts, not fabricated venue state.
  assert.equal(app.state.plan.tables.length,7);
  assert.equal(app.state.rules.length,6);
  assert.match($(".score-breakdown").textContent,/Place matching guests on floors: Language is Hebrew: \+6 points/);
  assert.doesNotMatch($(".score-breakdown").textContent,/hebrew-upper-preference|Unnamed consideration/);
  assert.match(root.textContent,/No assignment-specific score — see plan breakdown/);
  click($('.plan-entry [title="Details"]'));
  assert.match($(".plan-details").textContent,/Plan-wide scoring \(not attributed to this family\)/);
  assert.match($(".plan-details").textContent,/Language is Hebrew: \+6 points/);
  assert.doesNotMatch($(".plan-details").textContent,/No matching rule records/);
});

test("U4/U19/F3/U38: venue actions have visible names or icon tooltips and focused mobile panes", async () => {
  const {app,$,root}=await setup();
  app.show("import");
  assert.ok($("#guest-file").classList.contains("visually-hidden-file"));
  assert.equal($("#guest-file-trigger").title,"Choose guest list spreadsheet (CSV or XLSX)");
  assert.equal($("#guest-file-trigger").getAttribute("aria-label"),$("#guest-file-trigger").title);
  seed(app);
  app.show("map");
  for (const id of ["configuration-file","layout-file"]) {
    assert.ok($("#"+id).classList.contains("visually-hidden-file"));
    assert.ok($("#"+id+"-trigger").title.length>10);
  }
  for (const id of ["save-template","export-configuration","load-template","duplicate-template",
    "delete-template","validate-layout","export-layout","add-floor","add-table"]) {
    const action=$("#"+id);
    assert.ok(action,id+" must exist");
    assert.ok(action.classList.contains("icon-button") ||
      action.textContent.trim().length>3,id+" needs a visible name or a recognizable icon");
    assert.ok(action.title.length>4,id+" requires complete tooltip");
    assert.equal(action.getAttribute("aria-label"),action.title);
  }
  assert.match($("#add-table").textContent,/Add table/);
  for(const [id,label] of [["save-template","Save template"],
    ["load-template","Load template"],["export-layout","Export layout"],
    ["configuration-file-trigger","Import configuration"],
    ["layout-file-trigger","Import layout"]]){
    assert.match($("#"+id).textContent,new RegExp(label),
      id+" must explain its venue action without requiring a tooltip");
  }
  assert.equal($("#new-table-small-priority").parentElement.className,"priority-checkbox");
  assert.equal($("#table-G1-small-priority").parentElement.className,"priority-checkbox");
  assert.equal($(".map-layout").dataset.mobilePane,"map");
  click($("#venue-mobile-tables"));
  assert.equal($(".map-layout").dataset.mobilePane,"tables");
  assert.equal($("#venue-mobile-tables").getAttribute("aria-pressed"),"true");
  click($("#venue-mobile-map"));
  assert.equal($(".map-layout").dataset.mobilePane,"map");
  assert.ok(root.querySelector("#map-editor-svg"));
});

test("F2: network failure retains the last successful plan after edited inputs invalidate it", async () => {
  const {app,dom,$,root}=await setup(async path=>{
    if(path==="/v2/solve")throw Error("Server returned 503");
    return {};
  });
  seed(app);
  app.state.plan=structuredClone(plan);
  app.show("plan");
  // Changing an input marks the old plan stale, but it can still be displayed on failure.
  setValue($("#time-limit"),"4",dom.window);
  assert.equal(app.state.plan,null);
  click($("#solve-plan"));
  await until(()=>!!$("#retry-action"));
  assert.equal(app.state.plan,null);
  assert.equal(app.state.planStale,true);
  assert.match(root.textContent,/Previous seating plan — needs recalculation/);
  assert.match(root.textContent,/Table G1/);
  assert.match(root.textContent,/Table G1 — Party \(2\)/);
  assert.match($("#notice").textContent,/503/);
  assert.equal($("#download-json"),null);
  assert.equal($(".plan-entry"),null);
});

test("starting a new session requires a second explicit destructive action; Escape cancels", async () => {
  const {app,dom,$,root,storage}=await setup();
  seed(app);app.state.plan=structuredClone(plan);app.show("plan");
  const original=app.state.sessionId;
  const reset=$("#new-session");
  reset.dispatchEvent(new dom.window.KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
  click(reset);
  assert.equal(app.state.guests.length,3);
  assert.equal(app.state.sessionId,original);
  assert.ok($("#confirm-new-session"));
  assert.equal(dom.window.document.activeElement.id,"cancel-new-session");
  assert.ok(storage.getItem("seating-optimizer:session:v2").includes("Alice"));
  $("#new-session-confirmation").dispatchEvent(new dom.window.KeyboardEvent(
    "keydown",{key:"Escape",bubbles:true}));
  assert.equal($("#confirm-new-session"),null);
  assert.equal(app.state.guests.length,3);
  click($("#new-session"));
  click($("#cancel-new-session"));
  assert.equal(app.state.plan.status,"feasible");
  click($("#new-session"));
  click($("#confirm-new-session"));
  assert.equal(app.state.guests.length,0);
  assert.equal(app.state.plan,null);
  assert.equal(app.state.lastGoodPlan,null);
  assert.equal($("#confirm-new-session"),null);
  assert.match(root.textContent,/New empty session started/);
});

test("stale seating remains visible but read-only after changing inputs and reload", async () => {
  const {app,dom,$,root,storage}=await setup();
  seed(app);app.state.plan=structuredClone(plan);app.show("plan");
  setValue($("#time-limit"),"4",dom.window);
  assert.equal(app.state.plan,null);
  assert.equal(app.state.planStale,true);
  assert.ok($("#stale-plan-preview"));
  assert.match($("#stale-plan-preview").textContent,/Table G1 — Party \(2\)/);
  assert.equal($("#download-json"),null);
  app.show("rules");app.show("plan");
  assert.ok($("#stale-plan-preview"),"navigating cannot silently discard the preview");
  const saved=storage.getItem("seating-optimizer:session:v2");
  assert.match(saved,/"planStale":true/);
  const later=await setup(async()=>({}),{"seating-optimizer:session:v2":saved});
  later.app.show("plan");
  assert.ok(later.$("#stale-plan-preview"));
  assert.equal(later.app.state.plan,null);
  assert.match(later.root.textContent,/Re-optimize before using or printing/);
});

test("hard-rule infeasibility explains requirements in plain language and keeps raw diagnostics secondary",async()=>{
  const {app,root,$}=await setup();
  seed(app);
  app.state.rules=[{
    id:"hard-rule-123",name:"Quiet floor for Alice",
    description:"Alice needs a quiet floor on ground level.",
    engine:"venue",mechanism:"placement_by_criterion",
    mode:"hard",enabled:true,
    criterion:{subject:"guest",field:"mobility",op:"==",value:"wheelchair"},
    zones:["ground"]
  }];
  app.state.plan={...structuredClone(plan),status:"infeasible",total_score:null,
    assignments:[],score_breakdown:[],
    message:"Hard rules conflict with table capacities and party placement.",
    conflicting_constraints:["rule:hard-rule-123 (Quiet floor for Alice)"]};
  app.show("plan");
  assert.match(root.textContent,/Why no seating plan fits/);
  assert.match(root.textContent,/Quiet floor for Alice/);
  assert.match(root.textContent,/Alice needs a quiet floor on ground level/);
  assert.match(root.textContent,/not necessarily.*minimal/);
  assert.equal($(".rule-diagnostics")?.querySelector("summary")?.textContent,"Technical reference");
  assert.match($(".rule-diagnostics").textContent,/rule:hard-rule-123/);
  click($(".conflict-row button"));
  assert.equal(app.state.screen,"rules");
  assert.equal(app.state.expandedRuleId,"hard-rule-123");
});

test("table edits are validated before commit and rejected drafts stay visible",async()=>{
  let reject=true;
  const {app,root,$,dom,calls}=await setup(async path=>{
    if(path==="/v1/layouts/import"){
      if(reject) throw Error("Table drawing exceeds floor bounds");
      return {floors:[]};
    }
    return {};
  });
  seed(app);app.show("map");
  const editor=$('.table-editor[data-table-id="G1"]');
  assert.ok(editor);
  const capacity=$("#table-G1-capacity");
  assert.ok(capacity);
  const initial=app.state.tables.find(t=>t.id==="G1").capacity;
  setValue(capacity,String(initial+1),dom.window);
  await until(()=>editor.querySelector(".save-state").textContent.includes("Not saved"));
  assert.equal(app.state.tables.find(t=>t.id==="G1").capacity,initial,
    "rejected geometry cannot partially commit the table capacity");
  assert.equal(capacity.value,String(initial+1),"rejected draft remains editable");
  assert.match(editor.querySelector(".save-state").textContent,/floor bounds/);
  reject=false;
  editor.requestSubmit();
  await until(()=>app.state.tables.find(t=>t.id==="G1").capacity===initial+1);
  assert.ok(calls.some(([path])=>path==="/v1/layouts/import"));
  assert.match(root.textContent,/Server validated/);
});

test("incomplete imported chair counts never bypass geometry validation", async () => {
  let reject=true;
  const {app,root,$,dom,calls}=await setup(async (path,payload)=>{
    if(path==="/v1/layouts/import"){
      assert.equal(payload.tables,undefined,"incomplete metadata must be omitted");
      assert.ok(Array.isArray(payload.zones), "existing zones are supplied only as an omitted-property fallback");
      if(reject) throw Error("Table drawing G1 is outside room outline");
      return {floors:[]};
    }
    return {};
  });
  seed(app);
  app.state.layout=structuredClone(layout);
  app.state.tables.find(t=>t.id==="U1").capacity=null;
  app.show("map");
  const drawing=app.state.layout.floors[0].tables[0];
  const initialX=drawing.x;
  const x=$("#table-G1-x");
  setValue(x,"300",dom.window);
  await until(()=>$(".table-editor .save-state").textContent.includes("Not saved"));
  assert.equal(drawing.x,initialX);
  assert.equal(x.value,"300");
  assert.match($(".table-editor .save-state").textContent,/outside room outline/);
  reject=false;
  setValue(x,"30",dom.window);
  await until(()=>drawing.x===30);
  assert.equal(calls.filter(([path])=>path==="/v1/layouts/import").length,2);
  assert.match(root.textContent,/Geometry validated and saved locally/);
  assert.equal(app.state.validatedTables.G1,undefined,"incomplete metadata is not fully validated");
});

test("venue editor uses compact searchable rows and stable readable table names", async () => {
  const {app,dom,$,$$,root,calls}=await setup(async()=>({}));
  seed(app);app.show("map");
  assert.equal($$(".table-row-details").length,1);
  assert.ok($(".table-row-details summary").textContent.includes("G1"));
  assert.equal($("#new-table-id").value,"T3");
  assert.ok($(".table-advanced"),"shape and optional priorities stay under disclosure");
  assert.ok($("#new-table-properties-accessible"),"Accessible is available before entering any custom tag");
  assert.equal($("#new-table-properties-accessible").closest("details"),null);
  assert.equal($("#new-table-properties-accessible").checked,false);
  setValue($("#table-G1-name"),"Near entrance",dom.window);
  await until(()=>app.state.tables.find(t=>t.id==="G1")?.name==="Near entrance");
  assert.equal(app.state.tables[0].id,"G1","display rename never breaks linked table ID");
  assert.match(root.textContent,/Near entrance/);
  assert.ok(calls.some(([path])=>path==="/v1/layouts/import"));
  setValue($("#table-search"),"does-not-exist",dom.window);
  $("#table-search").dispatchEvent(new dom.window.Event("input",{bubbles:true}));
  assert.ok($(".table-row-details").hidden);
  setValue($("#table-search"),"Near entrance",dom.window);
  $("#table-search").dispatchEvent(new dom.window.Event("input",{bubbles:true}));
  assert.equal($(".table-row-details").hidden,false);
  click($("#add-table"));
  assert.equal(app.state.tables.length,3);
  assert.equal(app.state.tables[2].id,"T3");
  assert.equal(app.state.tables[2].name,"T3");
});

test("room outline stays a draft until backend accepts it; room can be reset", async () => {
  let accept=false;
  const {app,dom,$,root,calls}=await setup(async(path)=>{
    if(path==="/v1/layouts/import" && !accept) throw Error("Room outline outside allowed area");
    return {};
  });
  seed(app);app.show("map");
  click($("#start-room-outline"));
  const bg=$("#map-editor-svg rect");
  $("#map-editor-svg").getBoundingClientRect=()=>({left:0,top:0,width:400,height:300});
  for(const [x,y] of [[0,0],[390,0],[390,290],[0,290]]){
    const currentBg=root.querySelector("#map-editor-svg rect");
    root.querySelector("#map-editor-svg").getBoundingClientRect=()=>({left:0,top:0,width:400,height:300});
    currentBg.dispatchEvent(new dom.window.MouseEvent("click",{bubbles:true,clientX:x,clientY:y}));
  }
  assert.equal(app.state.roomDraft.length,4);
  assert.equal(app.state.layout.floors[0].room_outline,undefined);
  click($("#save-room-outline"));
  await until(()=>root.textContent.includes("Room outline outside allowed area"));
  assert.equal(app.state.layout.floors[0].room_outline,undefined);
  assert.equal(app.state.editingRoomOutline,true);
  accept=true;
  click($("#save-room-outline"));
  await until(()=>Array.isArray(app.state.layout.floors[0].room_outline));
  assert.equal(app.state.layout.floors[0].room_outline.length,4);
  assert.equal(app.state.editingRoomOutline,false);
  assert.ok(calls.filter(([path])=>path==="/v1/layouts/import").length>=2);
  click($("#clear-room-outline"));
  await until(()=>app.state.layout.floors[0].room_outline===null);
});

test("map resize handle changes dimensions without changing chair capacity", async () => {
  const {app,dom,$,root}=await setup();
  seed(app);app.state.focusedTableId="G1";app.show("map");
  const map=$("#map-editor-svg");
  map.getBoundingClientRect=()=>({left:0,top:0,width:400,height:300});
  const handle=$(".map-resize-handle");
  assert.ok(handle);
  const old=app.state.layout.floors[0].tables[0];
  const originalWidth=old.width;
  const down = new dom.window.MouseEvent("pointerdown", {bubbles:true,clientX:180,clientY:160});
  Object.defineProperties(down, {isPrimary:{value:true},pointerId:{value:undefined}});
  handle.dispatchEvent(down);
  dom.window.document.dispatchEvent(new dom.window.MouseEvent("pointermove",
    {bubbles:true,clientX:200,clientY:170}));
  dom.window.document.dispatchEvent(new dom.window.MouseEvent("pointerup",{bubbles:true}));
  await until(()=>app.state.layout.floors[0].tables[0].width>originalWidth);
  assert.equal(app.state.tables.find(t=>t.id==="G1").capacity,4);
  assert.equal(app.state.plan,null);
});

test("rename table ID requires explicit server validation and updates the linked plan inputs",async()=>{
  let accept=false;
  const {app,dom,$,root,calls}=await setup(async(path)=>{
    if(path==="/v2/configurations/validate"&&!accept)throw Error("Rejected table ID change");
    return {};
  });
  seed(app);
  app.state.rules=[{id:"p1",table:"G1",engine:"venue",mechanism:"locked_assignment"}];
  app.state.manualInstructions=[{id:"m1",action:"pin",place_type:"table",place_id:"G1"}];
  app.show("map");
  setValue($("#table-G1-id"),"Welcome",dom.window);
  assert.ok(app.state.tables.some(t=>t.id==="G1"),"typing does not rekey");
  click($("#rename-table-G1"));
  await until(()=>root.textContent.includes("Rejected table ID change"));
  assert.ok(app.state.tables.some(t=>t.id==="G1"),"failed validation preserves original ID");
  accept=true;
  click($("#rename-table-G1"));
  await until(()=>app.state.tables.some(t=>t.id==="Welcome"));
  assert.equal(app.state.layout.floors[0].tables[0].table_id,"Welcome");
  assert.equal(app.state.rules[0].table,"Welcome");
  assert.equal(app.state.manualInstructions[0].place_id,"Welcome");
  assert.ok(calls.some(([path,payload])=>path==="/v2/configurations/validate" &&
    payload.tables.some(t=>t.id==="Welcome")));
  assert.ok($("#table-Welcome-capacity"),"editor selectors rebind to new ID");
});

test("custom table labels remain consistent between venue and solved workspace",async()=>{
  const {app,$,root}=await setup();
  seed(app);
  app.state.tables[0].name="Near entrance";
  app.show("map");
  assert.match($("#map-editor-svg").textContent,/Near entrance/);
  app.state.plan={...structuredClone(plan),
    tables:[{...plan.tables[0],name:"Near entrance"}]};
  app.show("plan");
  assert.match(root.textContent,/Near entrance \(Table G1\)/);
  assert.ok($(".working-table-section"),"table still uses the original stable ID");
  assert.equal($(".working-table-section").dataset.tableId,"G1");
});

test("map inline rename preserves stable ID, cancels and validates before commit", async () => {
  let accept=false;
  const {app,dom,$,root}=await setup(async path=>{
    if(path==="/v1/layouts/import"&&!accept) throw Error("Rejected map label");
    return {};
  });
  seed(app);app.state.tables[0].name="Window";app.show("map");
  function edit(selector) {
    $(selector).dispatchEvent(new dom.window.MouseEvent("dblclick",{bubbles:true}));
    return $("#map-table-name");
  }
  let input=edit(".map-table-number");
  assert.equal(input.value,"Window");
  input.value="Cancelled";
  input.dispatchEvent(new dom.window.KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
  assert.equal(app.state.tables[0].name,"Window");
  input=edit(".map-table-label");
  input.value="Back row";
  input.form.requestSubmit();
  await until(()=>root.textContent.includes("Rejected map label"));
  assert.equal(app.state.tables[0].name,"Window");
  accept=true;
  input=edit(".map-table-number");
  input.value="Back row";input.form.requestSubmit();
  await until(()=>app.state.tables[0].name==="Back row");
  assert.equal(app.state.tables[0].id,"G1");
  assert.equal(app.state.layout.floors[0].tables[0].table_id,"G1");
  assert.equal($("#table-G1-name").value,"Back row");
});

test("dashed room markings use validated floor data and can be individually removed", async () => {
  const {app,$}=await setup();
  seed(app);app.show("map");
  click($("#start-room-marker"));
  [10,200,300,200].forEach((value,i)=> {$("#marker-coordinate-"+i).value=value;});
  click($("#save-room-marker"));
  await until(()=>app.state.layout.floors[0].room_markers?.length===1);
  assert.equal($(".room-marker").getAttribute("stroke-dasharray"),"7 5");
  click($("#remove-room-marker-0"));
  await until(()=>app.state.layout.floors[0].room_markers.length===0);
  assert.equal($(".room-marker"),null);
});

test("authored rules are explicit drafts; duplication preserves criteria but never activates them",async()=>{
  const {app,dom,$,root}=await setup();seed(app);
  chooseMechanism(app,$,dom,"inter","criterion_pairs");
  assert.equal(app.state.rules[0].enabled,false);
  setValue($("#criterion-field"),"language",dom.window);
  setValue($("#criterion-value"),"null",dom.window);
  openChunk(root,0,"where");
  setValue($("#criterion-scope"),"all",dom.window);
  openChunk(root,0,"strength");
  setValue($("#rule-polarity-0"),"penalty",dom.window);
  setValue($("#rule-weight-0"),"25",dom.window);
  assert.equal(app.state.rules[0].criterion.value,null);
  assert.equal(Object.hasOwn(app.state.rules[0].criterion,"scope"),false);
  assert.equal(app.state.rules[0].polarity,"penalty");
  $("#rule-enabled-0").checked=true;
  $("#rule-enabled-0").dispatchEvent(new dom.window.Event("change",{bubbles:true}));
  assert.equal(app.state.rules[0].enabled,true);
  click($("#duplicate-rule-0"));
  assert.equal(app.state.rules.length,2);
  assert.notEqual(app.state.rules[1].id,app.state.rules[0].id);
  assert.deepEqual(app.state.rules[1].criterion,app.state.rules[0].criterion);
  assert.equal(app.state.rules[1].enabled,false);
  assert.equal(app.state.rules[1].weight,25);
  openChunk(root,1,"strength");
  setValue($("#rule-weight-1"),"1",dom.window);
  assert.equal(app.state.rules[0].weight,25);
  assert.equal(app.state.rules[1].weight,1);
});

test("incomplete rules cannot be enabled; catalog restricts structural polarity",async()=>{
  const {app,dom,$,root}=await setup();seed(app);
  chooseMechanism(app,$,dom,"intra","split_term");
  assert.deepEqual([...$("#rule-polarity-0").options].map(o=>o.value),["penalty"]);
  chooseMechanism(app,$,dom,"inter","pair_relation");
  let first=$('select[aria-label="First family"]');
  setValue(first,first.options[1].value,dom.window);
  openChunk(root,1,"where");
  const second=$('select[aria-label="Second family"]');
  setValue(second,app.state.rules[1].targets[0],dom.window);
  assert.equal($("#rule-enabled-1").disabled,true);
  assert.match($(".rule-input-hint").textContent,/two different families/);
  chooseMechanism(app,$,dom,"venue","property_fit");
  assert.equal(app.state.rules[2].criterion.subject,"family");
  assert.ok([...$("#criterion-field").options].every(o=>!o.value||o.value==="party_size"||o.value.includes("(")));
});

test("Rules can solve via one shared v2 path and show exact current points, never stale points",async()=>{
  const {app,dom,$,calls,root}=await setup(async path=>{
    if(path==="/v2/solve") return {...plan,score_breakdown:[{rule_id:"rule-1",points:-5}],total_score:-5};
    return {};
  });seed(app);chooseMechanism(app,$,dom,"venue","holes_term");
  $("#rule-enabled-0").checked=true;
  $("#rule-enabled-0").dispatchEvent(new dom.window.Event("change",{bubbles:true}));
  click($("#optimize-rules"));
  await until(()=>app.state.plan?.total_score===-5);
  assert.equal(app.state.screen,"plan");
  assert.equal(calls.filter(([path])=>path==="/v2/solve").length,1);
  click($("#nav-rules"));
  assert.equal($(".rule-result-points").textContent,"Result: -5 pts");
  openChunk(root,0,"strength");
  setValue($("#rule-weight-0"),"25",dom.window);
  assert.equal($(".rule-result-points"),null);
  assert.match($(".rule-plan-status").textContent,/needs recalculation/);
});

test("hard pair grouping has explicit polarity but no scoring weight; criterion priority marks use family fields",async()=>{
  const {app,dom,$,root}=await setup();seed(app);
  chooseMechanism(app,$,dom,"inter","criterion_pairs");
  openChunk(root,0,"strength");
  setValue($("#rule-polarity-0"),"penalty",dom.window);
  setValue($("#rule-mode-0"),"hard",dom.window);
  assert.equal(app.state.rules[0].polarity,"penalty");
  assert.equal(app.state.rules[0].weight,null);
  assert.equal($("#rule-weight-0"),null);
  assert.equal($("#rule-polarity-0").value,"penalty");
  assert.equal($("#rule-polarity-0").selectedOptions[0].textContent,"Forbid unwanted mixing");
  chooseMechanism(app,$,dom,"stage","priority_mark");
  const selector=[...document.querySelectorAll("label")].find(el=>el.textContent.startsWith("Selector")).querySelector("select");
  setValue(selector,"criterion",dom.window);
  assert.equal(app.state.rules[1].criterion.subject,"family");
  assert.equal(app.state.rules[1].criterion.field,"party_size");
  assert.equal($("#rule-weight-1"),null);
});

test("marked small-party table can be used by a manually authored family-property preference",async()=>{
  const {app,dom,$,root}=await setup();seed(app);
  app.state.tables[0].small_group_priority=true;
  chooseMechanism(app,$,dom,"venue","property_fit");
  openChunk(root,0,"where");
  const marker=[...$("#rule-property").options].find(o=>o.value==="small_group_priority");
  assert.ok(marker);
  assert.equal(marker.textContent,"Small-party priority");
  setValue($("#rule-property"),"small_group_priority",dom.window);
  assert.equal(app.state.rules[0].property,"small_group_priority");
  assert.equal(app.state.rules[0].criterion.subject,"family");
  assert.equal(app.state.tables[0].properties.includes("small_group_priority"),false);
  assert.equal(app.state.rules[0].enabled,false);
});

test("pair selection controls have stable accessible labels independent of selected options",async()=>{
  const {app,dom,$,root}=await setup();seed(app);
  chooseMechanism(app,$,dom,"inter","pair_relation");
  const first=$('select[aria-label="First family"]');
  const second=$('select[aria-label="Second family"]');
  assert.ok(first);assert.ok(second);
  assert.equal(first.value,"");
  assert.equal(second.value,"");
  setValue(first,first.options[1].value,dom.window);
  openChunk(root,0,"where");
  assert.equal($('select[aria-label="Second family"]').value,"");
});

test("new rule selectors are unset and incomplete edits do not silently disable an active rule",async()=>{
  const {app,dom,$,root}=await setup();seed(app);
  app.state.guests[0].attributes.clan="Brown";
  chooseMechanism(app,$,dom,"inter","criterion_pairs");
  assert.equal($("#criterion-field").selectedOptions[0].textContent,"Choose a field");
  assert.equal($("#criterion-value").selectedOptions[0].textContent,"Any known value");
  assert.equal($("#criterion-value").value,"null");
  assert.equal($("#rule-enabled-0").checked,false);
  assert.equal($("#rule-enabled-0").disabled,true);
  openChunk(root,0,"strength");
  assert.match($(".rule-chunk-panel:not([hidden]) .rule-unit").textContent,/More points make this preference count more/);
  openChunk(root,0,"who");
  setValue($("#criterion-field"),"clan",dom.window);
  assert.equal($("#criterion-field").selectedOptions[0].textContent,"Clan");
  assert.equal(app.state.rules[0].criterion.value,null);
  assert.match($(".rule-summary").textContent,/Clan: any known value/);
  assert.deepEqual([...$("#criterion-op").options].map(o=>o.textContent),["is","is not","is one of"]);
  click($("#rule-enabled-0"));
  assert.equal(app.state.rules[0].enabled,true);
  setValue($("#criterion-op"),"!=",dom.window);
  assert.equal(app.state.rules[0].criterion.value,null);
  assert.equal($("#criterion-value").selectedOptions[0].textContent,"Choose a value");
  assert.equal(app.state.rules[0].enabled,true);
  assert.equal($("#rule-enabled-0").checked,true);
  assert.match($("#notice").textContent,/Fix this active rule before optimizing/);

  chooseMechanism(app,$,dom,"venue","locked_assignment");
  assert.equal($("#rule-target").selectedOptions[0].textContent,"Choose a family");
  assert.equal($("#rule-table").selectedOptions[0].textContent,"Choose a table");
  assert.equal($("#rule-enabled-1").disabled,true);
  assert.match($('[data-rule-id="rule-2"] .rule-summary').textContent,/Choose a family and table/);
  setValue($("#rule-target"),$("#rule-target").options[1].value,dom.window);
  assert.equal($("#rule-table").value,"");
  openChunk(root,1,"where");
  setValue($("#rule-table"),"G1",dom.window);
  assert.equal($("#rule-enabled-1").disabled,false);
  assert.equal($("#rule-enabled-1").checked,false);

  chooseMechanism(app,$,dom,"venue","property_need");
  assert.equal($("#rule-property").selectedOptions[0].textContent,"Choose a table property");
  setValue($("#criterion-field"),"mobility",dom.window);
  assert.equal($("#criterion-field").selectedOptions[0].textContent,"Mobility needs");
  assert.equal($("#criterion-value").value,"null");
  assert.equal($("#rule-enabled-2").disabled,true);
  openChunk(root,2,"where");
  setValue($("#rule-property"),"accessible",dom.window);
  assert.equal($("#rule-enabled-2").disabled,false);
  assert.equal($("#rule-enabled-2").checked,false);

  chooseMechanism(app,$,dom,"venue","placement_by_criterion");
  assert.deepEqual(app.state.rules[3].zones,[]);
  setValue($("#criterion-field"),"any(age)",dom.window);
  assert.equal($("#criterion-value").selectedOptions[0].textContent,"Choose a value");
  assert.equal($("#rule-enabled-3").disabled,true);
});


test("floor creation requires a visible name and explains canvas units", async () => {
  const {app, dom, $, root} = await setup();
  app.show("map");
  const name = $('#floor-form input[name="name"]');
  assert.equal(name.value, "");
  assert.match(name.placeholder, /^e\.g\./);
  assert.match($("#floor-form").textContent, /Canvas width \(map units\)/);
  assert.match($("#floor-dimensions-help").textContent, /drawing size and proportions/);
  click($("#add-floor"));
  assert.match($("#floor-form-error").textContent, /Enter a floor name/);
  assert.equal($("#floor-form-error").hidden, false);
  assert.equal(app.state.zones.length, 0);
  name.value = "Garden Hall";
  name.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  click($("#add-floor"));
  assert.deepEqual(app.state.zones, [{id:"floor-1",name:"Garden Hall",properties:[]}]);
  assert.match(root.textContent, /Added floor: Garden Hall/);
  assert.equal($("#map-editor-svg").getAttribute("aria-label"), "Interactive table layout for Garden Hall");
});
