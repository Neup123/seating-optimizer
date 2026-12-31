import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createApp } from "../../src/seating_optimizer/api/web/app.js";

const copy = value => JSON.parse(JSON.stringify(value));
const planStatusPolicy = {
  optimal:{complete:true,printable:true,reviewable:false,retryable:false},
  feasible:{complete:true,printable:true,reviewable:false,retryable:false},
  unknown:{complete:false,printable:false,reviewable:false,retryable:true}
};
async function setup(handler = async (path, payload) => {
  if (path === "/v1/layouts/import") {
    return JSON.parse(Buffer.from(payload.files[0].content_base64, "base64").toString("utf8"));
  }
  if (path === "/v2/configurations/validate") return copy(payload);
  return {};
}) {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {url:"http://localhost/"});
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  globalThis.btoa = raw => Buffer.from(raw, "binary").toString("base64");
  globalThis.URL = dom.window.URL;
  globalThis.Blob = dom.window.Blob;
  const root = document.getElementById("root"), calls = [];
  const api = {
    get: async path => path === "/v2/plan/status-capabilities" ? planStatusPolicy : [],
    post: async (path, payload) => {
      calls.push({path, payload:copy(payload)});
      return handler(path, payload);
    }
  };
  const app = createApp(root,api);
  await app.ready;
  const $ = id => document.getElementById(id);
  const names = id => [...$(id + "-suggestions").options].map(option => option.value);
  const type = (id,text) => {
    const input = $(id);
    assert.ok(input, "missing " + id);
    input.value = text;
    input.dispatchEvent(new dom.window.Event("input", {bubbles:true}));
  };
  const addTag = (picker,value) => {
    type(picker+"-tag",value);
    $(picker+"-add").click();
  };
  const checkTag = (picker,key) => {
    const input = [...$(picker).closest("fieldset").querySelectorAll('input[type="checkbox"]')]
      .find(check => check.dataset.attributeKey === key);
    assert.ok(input, "missing choice "+key);
    return input;
  };
  return {app, dom, root, calls, $, type, names, addTag, checkTag};
}

async function until(predicate) {
  for (let i=0;i<80;i++) {
    if (predicate()) return;
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  assert.fail("expected state not reached");
}

function file(layout) {
  const bytes = Buffer.from(JSON.stringify(layout));
  return {name:"synthetic-layout.json",size:bytes.length,
    arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)};
}

function createFloor(fixture,name) {
  fixture.root.querySelector('#floor-form input[name="name"]').value = name;
  fixture.$("add-floor").click();
}

test("floor/table entry combines shared textual suggestions and custom tags; passive metadata mirrors across solve and local save", async()=>{
  const f=await setup();
  const {app,$,names,addTag,checkTag,type}=f;
  app.state.guests=[
    {id:"g1",name:"Guest one",attributes:{language:"English, Greek",clan:"Brown",age:28,enabled:true}},
    {id:"g2",name:"Guest two",attributes:{language:"greek, French",interest:"Straße"}}
  ];
  app.show("map");
  assert.equal($("new-floor-properties-accessible").checked,false);
  assert.match($("new-floor-properties-accessible").closest("label").textContent,/Accessible/);
  assert.equal($("new-floor-properties-tag").getAttribute("list"),"new-floor-properties-suggestions");
  for (const value of ["English","Greek","Brown","French","Straße"])
    assert.ok(names("new-floor-properties").includes(value),"missing "+value);
  assert.equal(names("new-floor-properties").filter(value=>value.toLowerCase()==="greek").length,1);
  assert.ok(!names("new-floor-properties").includes("English, Greek"));
  addTag("new-floor-properties","Quiet");
  createFloor(f,"Garden Hall");
  assert.deepEqual(app.state.zones[0].properties,["Quiet"]);
  assert.deepEqual(app.state.layout.floors[0].properties,["Quiet"]);
  assert.match(f.root.textContent,/Tables on Garden Hall/);
  assert.equal(checkTag("floor-properties","quiet").checked,true);
  assert.equal($("floor-properties-accessible").checked,false);
  assert.equal($("new-table-properties-accessible").checked,false,
    "floor tags do not implicitly select matching table tags");
  assert.equal($("new-table-properties-accessible").closest("details"),null,
    "Accessible stays visible from the table creation panel");
  addTag("floor-properties","english"); // Uses the imported spelling.
  await until(()=>app.state.zones[0].properties.includes("English"));
  assert.deepEqual(app.state.zones[0].properties,["Quiet","English"]);
  $("floor-properties-accessible").click();
  await until(()=>app.state.layout.floors[0].properties.includes("accessible"));
  assert.deepEqual(app.state.layout.floors[0].properties,["Quiet","English","accessible"]);
  assert.equal($("new-table-properties-accessible").checked,false);
  assert.ok(names("new-table-properties").includes("Quiet"),"floor tags join the common vocabulary");
  checkTag("new-table-properties","quiet").click();
  $("new-table-properties-accessible").click();
  addTag("new-table-properties","strasse"); // Shared attributeKey case-fold.
  type("new-table-properties-tag","Window side, Low noise");
  // Explicit Add table also commits deliberately entered pending tags.
  $("add-table").click();
  assert.deepEqual(app.state.tables[0].properties,["Quiet","accessible","Straße","Window side","Low noise"]);
  assert.deepEqual(app.state.layout.floors[0].tables[0].properties,app.state.tables[0].properties);
  assert.match(f.root.querySelector(".table-row-heading").textContent,/Window side/);
  assert.equal(checkTag("table-T1-properties","quiet").checked,true);
  assert.ok(names("floor-properties").includes("Window side"),"new table tags become floor suggestions");
  assert.deepEqual(app.state.rules,[],"attributes alone must not create or enable rules");

  const problem=app.projectProblem();
  assert.deepEqual(problem.zones,[{id:"floor-1",name:"Garden Hall",properties:["Quiet","English","accessible"]}]);
  assert.deepEqual(problem.layout.floors[0].properties,problem.zones[0].properties);
  assert.deepEqual(problem.layout.floors[0].tables[0].properties,problem.tables[0].properties);
  assert.deepEqual(problem.rules,[]);
  const saved=JSON.parse(window.localStorage.getItem("seating-optimizer:session:v2")).data;
  assert.deepEqual(saved.zones[0].properties,problem.zones[0].properties);
  assert.deepEqual(saved.layout.floors[0].properties,problem.zones[0].properties);
});

test("existing table attribute entry validates once per committed change, retains rejected draft, and mirrors only a saved edit", async()=>{
  let reject=false;
  const f=await setup(async(path,payload)=>{
    if(path==="/v1/layouts/import" && reject) throw Error("Synthetic geometry validation failed");
    return {};
  });
  const {app,$,calls,type,addTag}=f;
  app.show("map");createFloor(f,"Terrace");
  $("add-table").click();
  assert.equal(app.state.tables.length,1);
  const id="table-T1-properties";
  type(id+"-tag","Aisle");
  $(id+"-tag").dispatchEvent(new f.dom.window.Event("change",{bubbles:true}));
  assert.equal(calls.filter(call=>call.path==="/v1/layouts/import").length,0,"typing/blur is only a draft");
  $(id+"-add").click();
  await until(()=>app.state.tables[0].properties.includes("Aisle"));
  assert.equal(calls.filter(call=>call.path==="/v1/layouts/import").length,1);
  assert.deepEqual(app.state.layout.floors[0].tables[0].properties,["Aisle"]);

  $(id+"-accessible").click();
  await until(()=>app.state.tables[0].properties.includes("accessible"));
  assert.equal(calls.filter(call=>call.path==="/v1/layouts/import").length,2,"checkbox must not submit twice");
  assert.deepEqual(app.state.layout.floors[0].tables[0].properties,["Aisle","accessible"]);

  reject=true;
  addTag(id,"Outside");
  await until(()=>f.root.querySelector(".table-editor .save-state").textContent.includes("Not saved"));
  assert.deepEqual(app.state.tables[0].properties,["Aisle","accessible"]);
  assert.deepEqual(JSON.parse($(id).value),["Aisle","accessible","Outside"]);
  assert.deepEqual(app.state.zones[0].properties,[],"table tags never copy to floor automatically");
  assert.deepEqual(app.state.rules,[]);
});

test("existing floor attribute draft waits for server validation and retries without losing the selection", async()=>{
  let accept=false;
  const f=await setup(async(path,payload)=>{
    assert.equal(path,"/v1/layouts/import");
    if (!accept) throw Error("Synthetic validation: choose unique attribute names");
    return JSON.parse(Buffer.from(payload.files[0].content_base64,"base64").toString("utf8"));
  });
  const {app,$,calls,addTag}=f;
  app.show("map");createFloor(f,"Garden");
  addTag("floor-properties","Quiet, Window");
  await until(()=>$("floor-properties-status").textContent.includes("Not saved"));
  assert.deepEqual(app.state.zones[0].properties,[]);
  assert.deepEqual(app.state.layout.floors[0].properties,[]);
  assert.deepEqual(JSON.parse($("floor-properties").value),["Quiet","Window"]);
  assert.equal($("retry-floor-properties").hidden,false);
  assert.deepEqual(calls[0].payload.zones[0].properties,["Quiet","Window"]);
  accept=true;
  $("retry-floor-properties").click();
  await until(()=>app.state.zones[0].properties.includes("Window"));
  assert.equal(calls.length,2);
  assert.deepEqual(app.state.zones[0].properties,["Quiet","Window"]);
  assert.deepEqual(app.state.layout.floors[0].properties,["Quiet","Window"]);
  assert.equal($("retry-floor-properties").hidden,true);
});

test("floor-edit validation responses cannot overwrite a newer edit after the editor rerenders",async()=>{
  const pending=[];
  const f=await setup((path,payload)=>{
    assert.equal(path,"/v1/layouts/import");
    return new Promise(resolve=>pending.push({resolve,payload}));
  });
  const {app,addTag}=f;
  app.show("map");createFloor(f,"New hall");
  addTag("floor-properties","Old pending");
  await until(()=>pending.length===1);
  // A different screen replaces the DOM but keeps the canonical floor.
  app.show("rules");app.show("map");
  addTag("floor-properties","New pending");
  await until(()=>pending.length===2);
  const validated=item=>JSON.parse(Buffer.from(item.payload.files[0].content_base64,"base64").toString("utf8"));
  pending[1].resolve(validated(pending[1]));
  await until(()=>app.state.zones[0].properties.includes("New pending"));
  pending[0].resolve(validated(pending[0]));
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(app.state.zones[0].properties,["New pending"]);
  assert.deepEqual(app.state.layout.floors[0].properties,["New pending"]);
});

test("portable layout import sends existing zones for omitted metadata and adopts validated explicit empty/new floor tags", async()=>{
  const returned = [];
  const f=await setup(async(path,payload)=>{
    assert.equal(path,"/v1/layouts/import");
    assert.ok(Array.isArray(payload.zones));
    assert.equal(payload.tables,undefined,"layout import is not a full table validation");
    return copy(returned.shift());
  });
  const {app,$,addTag,calls}=f;
  app.show("map");
  addTag("new-floor-properties","Quiet");
  createFloor(f,"Original Hall");

  // Mock the API's verified omitted-property fallback response. The actual
  // backend contract is covered separately by Python import tests.
  const geometry={floors:[{zone_id:"floor-1",width:700,height:450,tables:[]}]};
  returned.push({floors:[{...geometry.floors[0],properties:["Quiet"]}]});
  await app.loadLayoutFiles([file(geometry)]);
  assert.deepEqual(calls[0].payload.zones,[{id:"floor-1",name:"Original Hall",properties:["Quiet"]}]);
  assert.deepEqual(app.state.zones[0].properties,["Quiet"]);
  assert.deepEqual(app.state.layout.floors[0].properties,["Quiet"]);

  const explicit={floors:[
    {...geometry.floors[0],properties:[]},
    {zone_id:"terrace",width:350,height:300,properties:["Fresh air"],tables:[
      {table_id:"Side",x:10,y:12,width:65,height:80,shape:"rectangle",properties:["Aisle"]}
    ]}
  ]};
  returned.push(explicit);
  await app.loadLayoutFiles([file(explicit)]);
  assert.deepEqual(app.state.zones.find(zone=>zone.id==="floor-1"),
                   {id:"floor-1",name:"Original Hall",properties:[]});
  assert.deepEqual(app.state.zones.find(zone=>zone.id==="terrace").properties,["Fresh air"]);
  assert.deepEqual(app.state.layout.floors[1].properties,["Fresh air"]);
  assert.deepEqual(app.state.tables.find(table=>table.id==="Side").properties,["Aisle"]);
  assert.ok(f.root.querySelector("#floor-select").textContent.includes("Original Hall"));
});

test("complete configuration submission includes both floor and table property mirrors",async()=>{
  const f=await setup();
  const {app,$,type,addTag,calls}=f;
  app.show("map");
  addTag("new-floor-properties","Quiet");
  createFloor(f,"Upstairs");
  addTag("new-table-properties","Near door");
  $("add-table").click();
  app.state.templateDrawerOpen=true;
  app.render();
  type("template-name","Attribute template");
  $("save-template").click();
  await until(()=>app.state.templateSelected==="Attribute template");
  const request=calls.find(call=>call.path==="/v2/configurations/validate").payload;
  assert.deepEqual(request.zones[0].properties,["Quiet"]);
  assert.deepEqual(request.layout.floors[0].properties,["Quiet"]);
  assert.deepEqual(request.tables[0].properties,["Near door"]);
  assert.deepEqual(request.layout.floors[0].tables[0].properties,["Near door"]);
  assert.deepEqual(request.rules,[]);
});
