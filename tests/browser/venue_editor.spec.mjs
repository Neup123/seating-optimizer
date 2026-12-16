import {test,expect} from "@playwright/test";

test("real venue editor: compact defaults, rename, resize and persisted room outline", async ({page}) => {
  test.setTimeout(120000);
  await page.goto("/");
  await page.locator("#nav-map").click();
  await page.locator('#floor-form input[name="name"]').fill("Assembly hall");
  await page.locator("#add-floor").click();
  await expect(page.locator("#new-table-id")).toHaveValue("T1");
  await expect(page.locator("#new-table-capacity")).toHaveValue("10");
  await page.locator("#add-table").click();
  await expect(page.locator(".table-row-details")).toHaveCount(1);
  await expect(page.locator("#table-T1-name")).toBeVisible();
  await page.locator("#table-T1-name").fill("Near windows");
  await page.locator("#table-T1-name").blur();
  await expect(page.locator(".table-row-heading")).toContainText("Near windows");
  await expect(page.locator('[data-table-id="T1"]')).toHaveCount(2);
  const initialWidth=await page.locator("#table-T1-width").inputValue();
  const handle=page.locator("#map-editor-svg .map-resize-handle");
  const rect=await handle.boundingBox();
  if(!rect)throw Error("Resize handle not visible");
  await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);
  await page.mouse.down();
  await page.mouse.move(rect.x+rect.width/2+30,rect.y+rect.height/2+14,{steps:5});
  await page.mouse.up();
  await expect.poll(async()=>Number(await page.locator("#table-T1-width").inputValue()))
    .toBeGreaterThan(Number(initialWidth));

  // Keep this test table clear of the room corners and the canvas's
  // visually clipped 12px rounded border, just like an operator would.
  await page.locator("#table-T1-x").fill("40");
  await page.locator("#table-T1-x").blur();
  await page.locator("#table-T1-y").fill("40");
  await page.locator("#table-T1-y").blur();
  await expect(page.locator("#table-T1-y")).toHaveValue("40");
  await page.locator("#start-room-outline").click();
  const paintedFloor=page.locator("#map-editor-svg > rect").first();
  const cornerPositions=({width:w,height:h})=>[
    [16,3],[w-16,3],[w-3,16],[w-3,h-16],
    [w-16,h-3],[16,h-3],[3,h-16],[3,16],
  ];
  const floorBox=await paintedFloor.boundingBox();
  if(!floorBox)throw Error("Floor drawing unavailable");
  const corners=cornerPositions(floorBox);
  for(let index=0;index<corners.length;index++){
    const [x,y]=corners[index];
    // A locator click auto-scrolls and checks the real painted target;
    // page.mouse.click at off-screen coordinates can silently miss.
    await paintedFloor.click({position:{x,y}});
    await expect(page.locator(".room-corner")).toHaveCount(index+1);
  }
  await page.locator("#save-room-outline").click();
  await expect(page.locator("#notice")).toContainText("Room outline validated and saved");
  await expect(page.locator("#clear-room-outline")).toBeVisible();
  await page.reload();
  await page.locator("#nav-map").click();
  await expect(page.locator("#clear-room-outline")).toBeVisible();
  await expect(page.locator(".room-boundary")).toHaveCount(1);
  await expect(page.locator(".table-row-heading")).toContainText("Near windows");
  await page.locator("#table-T1-id").fill("Main");
  await page.locator("#rename-table-T1").click();
  await expect(page.locator("#table-Main-capacity")).toBeVisible();
  await expect(page.locator(".table-row-heading")).toContainText("Near windows");
  await expect(page.locator('[data-table-id="Main"]')).toHaveCount(2);
});

test("imported venue rejects out-of-room geometry even while chair counts are incomplete", async ({page}) => {
  await page.goto("/");
  await page.locator("#nav-map").click();
  const floor={zone_id:"hall",width:700,height:450,
    room_outline:[[10,10],[400,10],[400,440],[10,440]],
    tables:[
      {table_id:"A",x:40,y:40,width:100,height:80,shape:"rectangle"},
      {table_id:"B",x:40,y:180,width:100,height:80,shape:"rectangle"}
    ]};
  await page.locator("#layout-file").setInputFiles({
    name:"outline.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({floors:[floor]}))
  });
  const a=page.locator('form[data-table-id="A"]');
  const input=(key)=>a.locator("#table-A-"+key);
  const shape=page.locator('#map-editor-svg [data-table-id="A"] rect').first();
  await expect(input("capacity")).toBeVisible();
  await input("capacity").fill("5"); await input("capacity").blur();
  await expect(page.locator("#notice")).toContainText("Geometry validated");
  await expect(page.locator("#table-B-capacity")).toHaveValue("");
  async function rejectGeometry(action){
    const response=page.waitForResponse(r=>r.url().endsWith("/v1/layouts/import")&&r.request().method()==="POST");
    await action();
    expect((await response).status()).toBeGreaterThanOrEqual(400);
  }
  await rejectGeometry(async()=>{await input("x").fill("350");await input("x").blur();});
  await expect(a.locator(".save-state")).toContainText("outside room outline");
  await expect(input("x")).toHaveValue("350"); // retained draft
  await expect(shape).toHaveAttribute("x","40"); // saved drawing unchanged
  await input("x").fill("50");await input("x").blur();
  await expect(shape).toHaveAttribute("x","50");
  await expect(page.locator("#notice")).toContainText("Geometry validated");

  // Direct dragging and resizing are also rejected by the real API.
  const svg=page.locator("#map-editor-svg");
  await svg.scrollIntoViewIfNeeded();
  const box=await svg.boundingBox();
  async function dragOutside(target,canvasDx){
    await target.scrollIntoViewIfNeeded();
    const b=await target.boundingBox();
    if(!b||!box)throw Error("Map target unavailable");
    const x=b.x+b.width/2,y=b.y+b.height/2;
    await rejectGeometry(async()=>{
      await page.mouse.move(x,y);await page.mouse.down();
      await page.mouse.move(x+box.width*canvasDx/700,y,{steps:8});
      await page.mouse.up();
    });
    await expect(page.locator("#notice")).toContainText("outside room outline");
  }
  await dragOutside(shape,330);
  await expect(shape).toHaveAttribute("x","50");
  await dragOutside(page.locator('#map-editor-svg [data-table-id="A"] .map-resize-handle'),330);
  await expect(shape).toHaveAttribute("width","100");
  await page.reload();await page.locator("#nav-map").click();
  await expect(input("x")).toHaveValue("50");
  await expect(input("width")).toHaveValue("100");
  await expect(input("capacity")).toHaveValue("5");
  await expect(page.locator("#table-B-capacity")).toHaveValue("");
});
