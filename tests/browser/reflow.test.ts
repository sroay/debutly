import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { startFixture, type RunningFixture } from "../../fixture/server";
import { atSize, overflow, ReflowMeter } from "../../src/browser/reflow";

let fx: RunningFixture;
let browser: Browser;
beforeAll(async () => {
  fx = await startFixture();
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
  await fx.close();
});

it("measures each page at 320 pixels wide where it is, says what sticks out, and gives the window back", async () => {
  const context = await browser.newContext({ viewport: { width: 640, height: 400 } });
  const page = await context.newPage();
  const meter = new ReflowMeter();
  let requests = 0;
  page.on("request", (r) => {
    if (r.isNavigationRequest()) requests++;
  });
  for (const path of ["/team", "/usage", "/features"]) {
    await page.goto(fx.url + path);
    await meter.measure(page);
    await meter.measure(page); // once per page
  }
  expect(page.viewportSize()).toEqual({ width: 640, height: 400 });
  // Only the agent's own three visits: measuring opens nothing.
  expect(requests).toBe(3);
  await context.close();
  expect(meter.checks).toEqual([
    { url: `${fx.url}/team`, widthPx: 320, overflowPx: expect.any(Number), widest: expect.stringMatching(/^div\.banner \("Invite your whole team and save 20%"\), 900 px wide$/), exception: "" },
    { url: `${fx.url}/usage`, widthPx: 320, overflowPx: expect.any(Number), widest: expect.stringMatching(/^table/), exception: "it is inside a data table, which may scroll" },
    { url: `${fx.url}/features`, widthPx: 320, overflowPx: 0, widest: "", exception: "" },
  ]);
  expect(meter.checks[0].overflowPx).toBeGreaterThan(500);
});

it("finds what sticks out on a right-to-left page, where it spills to the left", async () => {
  const context = await browser.newContext({ viewport: { width: 640, height: 400 } });
  const page = await context.newPage();
  const meter = new ReflowMeter();
  await page.goto(`${fx.url}/ar/team`);
  await meter.measure(page);
  await context.close();
  expect(meter.checks[0].overflowPx).toBeGreaterThan(500);
  expect(meter.checks[0].widest).toMatch(/^div\.banner \("ادعُ فريقك بالكامل ووفّر ٢٠٪"\), 900 px wide$/);
});

it("doesn't call a page too wide when it can't be pushed sideways", async () => {
  const page = await browser.newPage();
  const wide = async (style: string) => {
    await page.setContent(`<!doctype html><style>${style}</style><nav style="position:absolute;top:0;left:0;width:300px;transform:translateX(1400px)">Menu</nav><p>Text</p>`);
    return (await atSize(page, { width: 390 }, () => overflow(page)))!.overflowPx;
  };
  expect(await wide("")).toBeGreaterThan(500);
  expect(await wide("body { overflow-x: hidden }")).toBe(0);
  expect(await wide("html { overflow-x: clip }")).toBe(0);
  await page.close();
});
