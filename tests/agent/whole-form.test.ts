import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Coverage } from "../../src/agent/coverage";
import { describeAction } from "../../src/agent/describe";
import { describeEffect } from "../../src/agent/effect";
import { describeInbox } from "../../src/agent/loop";
import { parseAgentReply } from "../../src/agent/parse-reply";
import { execute } from "../../src/browser/execute";
import { observe } from "../../src/browser/observe";
import { SignalCollector } from "../../src/browser/signals";
import type { Action } from "../../src/types";

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
});
afterAll(() => browser.close());

const FORM = `<form><label>Name <input id="n"></label><label>Kind <select id="k"><option>Tools</option><option>Toys</option></select></label><label>Fee <input id="f"></label><button>Save</button></form>`;
const form = async (html = FORM) => {
  await page.goto("about:blank");
  await page.setContent(html);
  const obs = await observe(page);
  const id = (name: string) => obs.elements.find((e) => e.name.startsWith(name))!.id;
  return { obs, id };
};

it("fills a whole form in on one turn", async () => {
  const { obs, id } = await form();
  const { action } = parseAgentReply(JSON.stringify({ reasoning: "The form.", action: { type: "fill", id: id("Name"), text: "Drill", more: [{ id: id("Kind"), text: "Toys" }, { id: id("Fee"), text: "2.50" }] } }));
  expect(await execute(page, action, obs, "http://app.test")).toEqual({});
  expect(await page.evaluate("[n.value, k.value, f.value]")).toEqual(["Drill", "Toys", "2.50"]);
  expect(describeAction(action, obs)).toMatch(/^typed "Drill" into .*; chose "Toys" in .*; typed "2.50" into /);
  const seen = new Coverage();
  seen.act(obs, action);
  expect(seen.untried(obs).map((e) => e.name)).toEqual(["Save"]);
});

it("stops at the field that fails, and says which and what is left", async () => {
  const { obs, id } = await form();
  const action: Action = { type: "fill", id: id("Name"), text: "Drill", more: [{ id: id("Kind"), text: "Boats" }, { id: id("Fee"), text: "2.50" }] };
  const { error } = await execute(page, action, obs, "http://app.test");
  expect(error).toMatch(/^"Kind.*\(1 more field not filled in\)$/s);
  expect(await page.evaluate("[n.value, f.value]")).toEqual(["Drill", ""]);
}, 60_000);

it("reads the newest email out, its links apart", () => {
  const text = describeInbox(
    [
      { subject: "Your loan", text: "Due back on 7 January.\n\nSee http://app.test/loans/1?t=abc", links: ["http://app.test/loans/1?t=abc"] },
      { subject: "Welcome", text: "An older one", links: [] },
    ],
    () => 1,
  );
  expect(text).toBe(`checked email → 2 emails: "Your loan" which says: "Due back on 7 January. See (link)" links: [email link 1] http://app.test/loans/1?t=abc; "Welcome"`);
});

it("tells what a downloaded text file holds, and only names another kind", async () => {
  const { obs, id } = await form(`<a download="loans.csv" href="data:text/csv,Item,Started%0ADrill,2026-11-02%0ASaw,2026-12-20">Export</a><a download="slip.pdf" href="data:application/pdf,x">Slip</a>`);
  const signals = new SignalCollector(page);
  const press = async (name: string) => {
    const action: Action = { type: "click", id: id(name) };
    await execute(page, action, obs, "http://app.test");
    await expect.poll(() => (signals as unknown as { buffer: unknown[] }).buffer.length).toBeGreaterThan(0);
    await signals.settle();
    return describeEffect(action, obs, obs, signals.drain(), {});
  };
  expect(await press("Export")).toBe("a file downloaded: loans.csv (3 lines), which begins:\nItem,Started\nDrill,2026-11-02\nSaw,2026-12-20\n");
  expect(await press("Slip")).toBe("a file downloaded: slip.pdf");
});
