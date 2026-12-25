import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { checksOf, pageFacts } from "../../src/sweep/checks";

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
});
afterAll(() => browser.close());

const pale = async (html: string) => {
  await page.setContent(`<!doctype html><html lang="en"><body>${html}</body></html>`);
  return (await pageFacts(page)).pale;
};

it("reports text too pale for any size, once for its colours", async () => {
  const facts = await pale(`<p style="color:#a9b5ae">Leave empty for no fee.</p><p style="color:#a9b5ae">Days it can be out.</p>`);
  expect(facts).toEqual([{ text: "Leave empty for no fee.", ratio: 2.1, color: "#a9b5ae", behind: "#ffffff" }]);
  const [check] = checksOf({ images: [], lostAnchors: [], heading: "", words: 9, passwordInUrl: false, pale: facts }, "http://app.test/items/new", "/items/new");
  expect(check).toMatchObject({ check: "pale_text", title: 'Text on /items/new is too pale to read easily: "Leave empty for no fee."' });
});

it("reads new colour notations, see-through ink and a parent's background", async () => {
  expect(await pale(`<p style="color:oklch(0.85 0.02 250)">Pale in oklch</p>`)).toHaveLength(1);
  expect(await pale(`<div style="background:#fff"><p style="color:rgb(0 0 0 / 30%)">See-through ink</p></div>`)).toHaveLength(1);
  expect(await pale(`<div style="background:#123"><p style="color:#fff">White on navy</p></div>`)).toEqual([]);
});

it("says nothing when it can't be sure, or the text is meant to stand back", async () => {
  const quiet = [
    `<p style="color:#767676">Grey that passes</p>`,
    `<p style="color:#949494">Between the limits: it depends on the size</p>`,
    `<button disabled style="color:#ccc">Continue</button>`,
    `<label style="color:#ccc"><input type="checkbox" disabled> Not on this plan</label>`,
    `<p aria-hidden="true" style="color:#ddd">Decoration only</p>`,
    `<div style="background:url(x.png)"><p style="color:#fff">Over a picture</p></div>`,
    `<div style="background:linear-gradient(#000,#111)"><p style="color:#fff">Over a gradient</p></div>`,
    `<div style="background:#000;height:90px"></div><p style="position:absolute;top:10px;color:#fff">Laid over a dark block</p>`,
    `<p style="background:linear-gradient(red,blue);background-clip:text;color:transparent">Gradient letters</p>`,
    `<div style="opacity:.2"><p>Fading in just now</p></div>`,
    `<p style="color:#eee;display:none">Not on the page</p>`,
    `<p style="color:#ddd">* / |</p>`,
  ];
  for (const html of quiet) expect(await pale(html), html).toEqual([]);
});
