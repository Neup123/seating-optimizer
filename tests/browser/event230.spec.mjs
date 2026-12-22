import {execFileSync} from "node:child_process";
import {test, expect} from "@playwright/test";

// Full Chromium supports the native PDF viewer; the default headless shell does not.
test.use({channel:"chromium",viewport:{width:1600,height:1000},deviceScaleFactor:2});
const shot=(page,info,name)=>page.screenshot({path:info.outputPath(name+".png")});
const loc=(page,id)=>page.locator("#"+id);
// Chromium's native PDF viewer is not exposed as ordinary page DOM.
// Wait for painted document pixels, rather than just a blob URL or iframe load.
async function waitForPdfPaint(page, id){
  const frame=loc(page,id);
  await expect(frame).toHaveAttribute("src",/^blob:/);
  await frame.scrollIntoViewIfNeeded();
  await expect(frame).toBeVisible();
  // Use the full compositor screenshot at native device resolution.
  // Locator screenshots can omit the PDF plugin's composited surface.
  try { await expect.poll(async()=>{
    const bounds=await frame.boundingBox();
    const png=await page.screenshot({scale:"device"});
    return page.evaluate(async ({base64,bounds})=>{
      const img=new Image();
      img.src="data:image/png;base64,"+base64;
      await img.decode();
      const canvas=document.createElement("canvas");
      canvas.width=img.width;canvas.height=img.height;
      const ctx=canvas.getContext("2d");ctx.drawImage(img,0,0);
      const scale=img.width/window.innerWidth;
      const x=Math.max(0,Math.ceil(bounds.x*scale));
      const y=Math.max(0,Math.ceil((bounds.y+65)*scale));
      const w=Math.min(img.width-x,Math.floor(bounds.width*scale));
      const h=Math.min(img.height-y,Math.floor((bounds.height-65)*scale));
      if(w<=0||h<=0)return false;
      const {data}=ctx.getImageData(x,y,w,h);
      const white=i=>data[i]>235&&data[i+1]>235&&data[i+2]>235;
      const dark=i=>data[i]<180&&data[i+1]<180&&data[i+2]<180;
      // Find dark strokes surrounded by page white, not the dark viewer shell.
      let paper=0,marks=0;
      for(let row=0;row<h;row++){
        for(let col=8;col<w-8;col++){
          const i=4*(row*w+col);
          if(white(i))paper++;
          if(dark(i)&&white(i-32)&&white(i+32))marks++;
        }
      }
      return paper>2000&&marks>=20;
    },{base64:png.toString("base64"),bounds});
  },{timeout:30000,message:"Native PDF preview must paint paper and document marks"}).toBe(true); } catch(error) {
    await page.screenshot({path:test.info().outputPath(id+"-paint-failure.png")});
    throw error;
  }
}
async function solve(page,button="solve-plan"){
  const pending=page.waitForResponse(r=>r.url().endsWith("/v2/solve")&&r.request().method()==="POST");
  await loc(page,button).click();
  const response=await pending;
  expect(response.status()).toBe(200);
  const plan=await response.json();
  expect(["optimal","feasible"]).toContain(plan.status);
  await expect(page.locator(".working-table-section").first()).toBeVisible();
  return {plan,problem:response.request().postDataJSON()};
}
const count=plan=>plan.assignments.reduce((n,a)=>n+a.guest_ids.length,0);
async function addRule(page,engine,mechanism){
  await loc(page,"new-rule-engine").selectOption(engine);
  await loc(page,"new-rule-mechanism").selectOption(mechanism);
  await loc(page,"add-rule").click();
}
async function expand(page,index){
  const button=page.locator(".rule-accordion").nth(index).locator(".expand-rule");
  if(await button.getAttribute("aria-expanded")!=="true")await button.click();
}
async function selectParty(page,name){
  await loc(page,"view-people").click();
  await loc(page,"plan-search").fill(name);
  await expect(page.locator(".plan-entry").first()).toBeVisible();
  await page.locator(".plan-check input[type=checkbox]").first().check();
  await expect(loc(page,"plan-selection")).toBeVisible();
}
test("230 guests: operator venue, rules, solve, move, overflow, export and reload",async({page},info)=>{
  test.setTimeout(300000);
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  await page.goto("/");
  // 115 two-person parties, 23 ten-chair tables. No production data.
  const csv=["Guest Name,Party Size,Language"];
  for(let i=0;i<115;i++)csv.push("Family "+String(i).padStart(3,"0")+",2,"+(i<55?"Greek":"English"));
  await loc(page,"guest-file").setInputFiles({name:"event-230.csv",mimeType:"text/csv",buffer:Buffer.from(csv.join("\n"))});
  await expect(loc(page,"map-guest-name")).toHaveValue("name");
  await expect(loc(page,"map-party-size")).toHaveValue("size");
  await shot(page,info,"01-detected-import");
  await loc(page,"import-guests").click();
  await expect(loc(page,"notice")).toContainText("Imported 230 guests");
  await loc(page,"nav-map").click();
  const floors=[{zone_id:"hall",width:2200,height:1200,tables:Array.from({length:23},(_,i)=>({
    table_id:"T"+String(i+1).padStart(2,"0"),x:40+(i%6)*350,y:40+Math.floor(i/6)*280,width:180,height:120,shape:"rectangle"
  }))}];
  await loc(page,"layout-file").setInputFiles({name:"event-hall.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({floors}))});
  for(const t of floors[0].tables){
    const row=page.locator('form[data-table-id="'+t.table_id+'"]').locator("..");
    if(!(await row.evaluate(n=>n.open)))await row.locator("summary").click();
    const capacity=loc(page,"table-"+t.table_id+"-capacity");
    await capacity.fill("10");await capacity.blur();
    await expect(row.locator(".save-state")).toContainText(/Saved locally|Server validated/);
  }
  const firstRow=page.locator('form[data-table-id="T01"]').locator("..");
  if(!(await firstRow.evaluate(n=>n.open)))await firstRow.locator("summary").click();
  await loc(page,"table-T01-name").fill("Window table");await loc(page,"table-T01-name").blur();
  await expect(loc(page,"notice")).toContainText("Saved and validated table T01");
  await expect(firstRow.locator("summary")).toContainText("Window table");
  const shape=page.locator('#map-editor-svg [data-table-id="T01"] rect').first();
  await shape.scrollIntoViewIfNeeded();
  const b=await shape.boundingBox(),oldX=await shape.getAttribute("x");
  await page.mouse.move(b.x+b.width/2,b.y+b.height/2);
  await page.mouse.down();await page.mouse.move(b.x+b.width/2+12,b.y+b.height/2,{steps:8});await page.mouse.up();
  await expect(shape).not.toHaveAttribute("x",oldX);
  const movedX=await shape.getAttribute("x");
  await loc(page,"start-room-marker").click();
  const bg=page.locator("#map-editor-svg > rect").first(),box=await bg.boundingBox();
  await bg.click({position:{x:box.width*.05,y:box.height*.97}});
  await bg.click({position:{x:box.width*.95,y:box.height*.97}});
  await loc(page,"save-room-marker").click();
  await expect(loc(page,"notice")).toContainText("Room markings saved");
  await loc(page,"validate-layout").click();
  await expect(loc(page,"notice")).toContainText("Venue layout validated");
  await shot(page,info,"02-venue");
  await page.reload();await loc(page,"nav-map").click();
  await expect(shape).toHaveAttribute("x",movedX);
  await expect(page.locator(".room-marker")).toHaveCount(1);
  await loc(page,"nav-rules").click();
  await addRule(page,"inter","criterion_pairs");
  await loc(page,"criterion-field").selectOption("language");
  await loc(page,"criterion-value").selectOption("null");
  await loc(page,"rule-polarity-0").selectOption("reward");
  await loc(page,"rule-weight-0").selectOption("5");
  await loc(page,"rule-enabled-0").check();
  await loc(page,"duplicate-rule-0").click();
  await expect(loc(page,"rule-enabled-1")).not.toBeChecked();
  const counts="1 active · 1 inactive";
  await expect(loc(page,"notice")).toContainText(counts);
  await expect(page.locator(".stats .pill").nth(2)).toContainText(counts);
  await expect(page.locator(".rules-list .pill")).toHaveText(counts);
  await expect(loc(page,"rule-polarity-1")).toHaveValue("reward");
  await loc(page,"delete-rule-1").click();await loc(page,"cancel-rule-delete-1").click();
  await expect(page.locator(".rule-accordion")).toHaveCount(2);
  await loc(page,"delete-rule-1").click();await loc(page,"confirm-rule-delete-1").click();
  await expect(page.locator(".rule-accordion")).toHaveCount(1);
  await expand(page,0);
  await page.locator(".rule-accordion-body").getByLabel("Name",{exact:true}).fill("Language preference");
  await page.locator(".rule-accordion-body").getByLabel("Name",{exact:true}).blur();
  await shot(page,info,"03-authored-rule");
  const a=await solve(page,"optimize-rules");
  expect(count(a.plan)).toBe(230);expect(a.plan.not_seated).toEqual([]);
  expect(a.plan.score_breakdown).toHaveLength(1);
  await expect(page.locator(".score-breakdown")).toContainText("Language preference");
  await shot(page,info,"04-plan-score");
  await loc(page,"nav-rules").click();await expand(page,0);
  await loc(page,"rule-enabled-0").uncheck();await loc(page,"rule-enabled-0").check();
  await loc(page,"rule-polarity-0").selectOption("penalty");
  await loc(page,"rule-weight-0").selectOption("25");
  const second=await solve(page,"optimize-rules");
  expect(count(second.plan)).toBe(230);
  expect(second.problem.rules[0]).toMatchObject({polarity:"penalty",weight:25,enabled:true});
  await selectParty(page,"Family 000");
  await loc(page,"intent-move-to").click();
  await loc(page,"find-reassign-options").click();
  await expect(loc(page,"reassign-results")).toBeVisible({timeout:90000});
  await shot(page,info,"05-reassignment-options");
  await page.locator(".reassign-option button").first().click();
  await expect(loc(page,"stored-instructions")).toBeVisible();
  await expect(loc(page,"stored-instructions")).toContainText("Move to:");
  await loc(page,"stored-instructions").scrollIntoViewIfNeeded();
  await shot(page,info,"06-reassignment-applied");
  await selectParty(page,"Family 001");
  await loc(page,"intent-unseat-party").click();await loc(page,"cancel-unseat-party").click();
  await loc(page,"intent-unseat-party").click();await loc(page,"confirm-unseat-party").click();
  await expect(loc(page,"notice")).toContainText("to the not-seated list");
  await loc(page,"view-print").click();await loc(page,"print-format").selectOption("not-seated");
  await expect(loc(page,"list-preview")).toHaveAttribute("srcdoc",/Family 001/);
  await shot(page,info,"07-overflow");
  for(const format of ["people","groups-table","cards","floor"]){
    const cards=format==="cards"?page.waitForResponse(r=>r.url().includes("/exports/table-cards/pdf")):null;
    await loc(page,"print-format").selectOption(format);
    if(cards){
      const response=await cards;
      expect(response.ok()).toBe(true);
      const sizes=execFileSync("python",["-c",`
from io import BytesIO
from sys import stdin
from pypdf import PdfReader

sizes = []
def record(text, _matrix, _text_matrix, _font, size):
    if "Family " in text:
        sizes.append(size)
PdfReader(BytesIO(stdin.buffer.read())).pages[0].extract_text(visitor_text=record)
print(min(sizes))
`],{input:await response.body(),encoding:"utf8"});
      expect(Number(sizes.trim())).toBeGreaterThanOrEqual(14);
      await waitForPdfPaint(page,"cards-preview");
    }
    else if(format==="floor")await waitForPdfPaint(page,"floor-preview");
    else await expect(loc(page,"list-preview")).toHaveAttribute("srcdoc",/<table>/);
    await shot(page,info,"08-print-"+format);
  }
  const download=page.waitForEvent("download");await loc(page,"download-json").click();
  expect((await download).suggestedFilename()).toBe("seating-plan.json");
  await page.reload();
  await expect(page.locator(".pill").first()).toContainText("230 guests");
  await loc(page,"nav-rules").click();await expand(page,0);
  await expect(loc(page,"rule-polarity-0")).toHaveValue("penalty");
  await expect(loc(page,"rule-weight-0")).toHaveValue("25");
  await page.setViewportSize({width:390,height:844});
  for(const screen of ["import","map","rules","plan"]){
    await loc(page,"nav-"+screen).click();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
    await shot(page,info,"09-mobile-"+screen);
  }
  expect(errors).toEqual([]);
});
