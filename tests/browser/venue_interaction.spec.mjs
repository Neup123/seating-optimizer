import {test, expect} from "@playwright/test";

async function setupVenue(page, mobile=false) {
  await page.goto("/");
  await page.locator("#nav-map").click();
  await page.locator('#floor-form input[name="name"]').fill("Assembly hall");
  await page.locator("#add-floor").click();
  if (mobile) await page.locator("#venue-mobile-tables").click();
  for (let i=0;i<4;i++) await page.locator("#add-table").click();
  if (mobile) await page.locator("#venue-mobile-map").click();
  await page.locator("#map-editor-svg").scrollIntoViewIfNeeded();
}
const group = (page,id) => page.locator(`#map-editor-svg [data-table-id="${id}"]`);
const name = (page,id) => group(page,id).locator(".map-table-label").first();
async function rename(page,id,newName,number=false) {
  await (number ? group(page,id).locator(".map-table-number") : name(page,id)).dblclick();
  await expect(page.locator("#map-table-name")).toBeFocused();
  await page.locator("#map-table-name").fill(newName);
  await page.locator("#map-table-name").press("Enter");
  await expect(name(page,id)).toHaveText(newName);
}
async function drag(page, element, dx, dy) {
  await element.scrollIntoViewIfNeeded();
  const b=await element.boundingBox();
  if (!b) throw Error("Drag target unavailable");
  await page.mouse.move(b.x+b.width/2,b.y+b.height/2);
  await page.mouse.down();
  await page.mouse.move(b.x+b.width/2+dx,b.y+b.height/2+dy,{steps:8});
  await page.mouse.up();
}
async function addMarker(page) {
  await page.locator("#start-room-marker").click();
  const map=page.locator("#map-editor-svg");
  const bg=map.locator(":scope > rect").first();
  // Marker clicks belong to the SVG, including points over a table. Targeting
  // its background rectangle would wait forever when a table occupies a point.
  for(const fraction of [0.05,0.95]){
    const [frame,b]=await Promise.all([map.boundingBox(),bg.boundingBox()]);
    if(!frame||!b)throw Error("Marker canvas unavailable");
    await map.click({position:{
      x:b.x-frame.x+b.width*fraction,y:b.y-frame.y+b.height*0.75
    },timeout:5000});
  }
  await expect(page.locator(".room-marker")).toHaveCount(1); // draft preview
  await page.locator("#save-room-marker").click();
  await expect(page.locator("#notice")).toContainText("Room markings saved");
}
test.describe("owner desktop review",()=>{
  test.use({viewport:{width:1600,height:1000},deviceScaleFactor:2});
  test("direct drag, inline name and number edit, marker and reload",async({page},info)=>{
    await setupVenue(page);
    const shape=group(page,"T1").locator("rect").first();
    const before=Number(await shape.getAttribute("y"));
    await drag(page,shape,12,120);
    await expect.poll(async()=>Number(await shape.getAttribute("y"))).toBeGreaterThan(before);
    await expect(page.locator("#table-T1-y")).not.toHaveValue(String(before));
    await rename(page,"T1","Window");
    await rename(page,"T1","Window side",true);
    await name(page,"T1").dblclick();
    await page.locator("#map-table-name").fill("Cancelled");
    await page.locator("#map-table-name").press("Escape");
    await expect(name(page,"T1")).toHaveText("Window side");
    await addMarker(page);
    await page.reload();
    await page.locator("#nav-map").click();
    await expect(name(page,"T1")).toHaveText("Window side");
    await expect(page.locator(".room-marker")).toHaveCount(1);
    await expect(page.locator("#table-T1-name")).toHaveValue("Window side");
    await page.locator("#map-editor-svg").scrollIntoViewIfNeeded();
    await page.locator("#map-editor-svg").evaluate(el=>el.closest(".card").scrollIntoView({block:"start"}));
    await page.screenshot({path:info.outputPath("venue-desktop.png")});
    await group(page,"T1").locator(".map-table-number").dblclick();
    await expect(page.locator("#map-table-name")).toBeVisible();
    await page.screenshot({path:info.outputPath("venue-desktop-inline.png")});
    await page.locator("#map-table-name").press("Escape");
    await page.locator(".room-marker-list summary").click();
    await page.locator("#remove-room-marker-0").click();
    await expect(page.locator(".room-marker")).toHaveCount(0);
  });
});

test.describe("owner mobile review",()=>{
  test.use({viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true});
  test("touch double tap, touch drag, and marker",async({page},info)=>{
    await setupVenue(page,true);
    await name(page,"T1").tap();
    await name(page,"T1").tap();
    await expect(page.locator("#map-table-name")).toBeVisible();
    await page.locator("#map-table-name").fill("Window side");
    await page.locator("#map-editor-svg").evaluate(el=>el.closest(".card").scrollIntoView({block:"start"}));
    await page.screenshot({path:info.outputPath("venue-mobile-inline.png")});
    await page.locator('button[aria-label="Save table name"]').tap();
    await expect(name(page,"T1")).toHaveText("Window side");
    // Real touch stream using Chromium's protocol, not synthetic DOM events.
    const shape=group(page,"T1").locator("rect").first();
    await shape.scrollIntoViewIfNeeded();
    const b=await shape.boundingBox();
    const before=Number(await shape.getAttribute("y"));
    const cdp=await page.context().newCDPSession(page);
    const x=b.x+b.width/2,y=b.y+b.height/2;
    await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y}]});
    for(let i=1;i<=5;i++) await cdp.send("Input.dispatchTouchEvent",{
      type:"touchMove",touchPoints:[{x:x+2*i,y:y+14*i}]});
    await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    await expect.poll(async()=>Number(await shape.getAttribute("y"))).toBeGreaterThan(before);
    // A swipe starting on empty floor must scroll instead of moving a table.
    const empty=page.locator("#map-editor-svg > rect").first();
    await empty.scrollIntoViewIfNeeded();
    const floorBox=await empty.boundingBox();
    const scrollBefore=await page.evaluate(()=>scrollY);
    const sx=floorBox.x+floorBox.width*.9, sy=floorBox.y+floorBox.height*.55;
    await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:sx,y:sy}]});
    for(let i=1;i<=5;i++) await cdp.send("Input.dispatchTouchEvent",{
      type:"touchMove",touchPoints:[{x:sx,y:sy+9*i}]});
    await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    await expect.poll(()=>page.evaluate(()=>scrollY)).toBeLessThan(scrollBefore);
    await addMarker(page);
    await page.reload();
    await page.locator("#nav-map").click();
    await expect(page.locator(".room-marker")).toHaveCount(1);
    await expect(name(page,"T1")).toHaveText("Window side");
    await page.locator("#map-editor-svg").scrollIntoViewIfNeeded();
    await page.locator("#map-editor-svg").evaluate(el=>el.closest(".card").scrollIntoView({block:"start"}));
    await page.screenshot({path:info.outputPath("venue-mobile.png")});
    await page.locator("#venue-mobile-tables").tap();
    await page.locator("#table-search").scrollIntoViewIfNeeded();
    await page.screenshot({path:info.outputPath("venue-mobile-table-settings.png")});
  });
});
