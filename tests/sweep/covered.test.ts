import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testerUnits } from "../../src/agent/tester";
import { PHONE } from "../../src/browser/execute";
import { detectFindings } from "../../src/detect/findings";
import { coveredControl } from "../../src/sweep/covered";
import { runSweep } from "../../src/sweep/sweep";
import { startSmallApp } from "./small-app";

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: PHONE });
});
afterAll(() => browser.close());

const bar = (style: string, inside: string, attrs = "") => `<div ${attrs} style="position:fixed;left:0;right:0;background:#eee;${style}">${inside}</div>`;
const tabs = bar("bottom:0;height:64px;z-index:20", "<a href='/a'>Home</a> <a href='/b'>Classes</a>", "id='tabs'");
const saveBar = bar("bottom:0;height:56px;z-index:10", "<button type='button'>Cancel</button><button>Save changes</button>");
const long = "<div style='height:2000px'>Text</div>";
const cell = (inside: string, style = "") => `<td style="min-width:130px;padding:8px;background:#fff;${style}">${inside}</td>`;
const table = `<div style="overflow-x:auto;width:100%"><table>${[1, 2, 3, 4].map((r) => `<tr>${cell(`<a href="/class/${r}">Class ${r}</a>`, "position:sticky;left:0;z-index:1")}${[1, 2, 3, 4, 5].map((c) => cell(`<a href="/c/${r}/${c}">Edit ${c}</a>`)).join("")}</tr>`).join("")}</table></div>`;
const chips = `<div style="display:flex;overflow-x:auto;gap:8px;width:100%">${["Yoga", "Pilates", "Boxing", "Dance", "Spin", "Swim", "Run", "Row"].map((t) => `<button style="flex:none;width:80px">${t}</button>`).join("")}<div style="position:sticky;right:0;flex:none;width:110px;background:#fff;z-index:2"><a href="/filters" style="display:block;height:30px">All filters</a></div></div>`;
const header = (inside: string) => `<header style="position:fixed;top:0;left:0;right:0;height:60px;background:#eee;z-index:5"><nav><button>Menu</button> <button>${inside}</button></nav></header>`;
const look = async (body: string, head = "") => {
  await page.setContent(`<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>body{margin:0}</style>${head}</head><body>${body}</body></html>`);
  return coveredControl(page);
};

describe("a control nobody can reach on a phone", () => {
  it("finds a save bar under the tab bar, by the button people come for", async () => {
    expect(await look(long + saveBar + tabs)).toEqual({ name: "Save changes", what: "button", by: "Home Classes" });
  });
  it("finds the last field of a page that ends behind the bar, and the first under a header", async () => {
    expect(await look(`${long}<label>Note <input style="height:30px"></label>${tabs}`)).toMatchObject({ name: "Note", what: "field" });
    expect(await look(bar("top:0;height:60px;z-index:5", "<a href='/'>Shop</a> <a href='/sale'>Sale</a>") + `<a href="/x">Back</a>` + long)).toMatchObject({ name: "Back", what: "link", by: "Shop Sale" });
  });
  it("finds one under a tab bar of buttons that is marked as navigation, and a field under its form's own save bar", async () => {
    expect(await look(long + saveBar + bar("bottom:0;height:64px;z-index:20", "<nav><button>Home</button> <button>Classes</button></nav>"))).toMatchObject({ name: "Save changes" });
    expect(await look(`<form>${long}<label>Note <input style="height:30px"></label>${saveBar}</form>`)).toMatchObject({ name: "Note", by: expect.stringMatching(/Save changes$/) });
  });
  it("finds one under tabs of icons with a heading only screen readers get", async () => {
    const icon = "<svg width=20 height=20><path d='M0 0L16 16'/></svg>";
    expect(await look(long + saveBar + bar("bottom:0;height:64px;z-index:20", `<h2 style="position:absolute;width:1px;height:1px;overflow:hidden">Menu</h2><ul style="margin:0"><li><a href="/a">${icon}</a></li><li><a href="/b">${icon} New</a></li></ul>`, "role='navigation'"))).toMatchObject({ name: "Save changes" });
  });
  it("finds a save bar under the tab bar on a page with a table that scrolls sideways", async () => {
    expect(await look(table + long + saveBar + tabs)).toMatchObject({ name: "Save changes" });
  });
  it("finds one that ends up behind the bar in a box that scrolls", async () => {
    expect(await look(`<main style="height:100vh;overflow-y:auto">${long}<button>Send</button></main>${tabs}`)).toMatchObject({ name: "Send" });
  });
  it("leaves the page as it was", async () => {
    await look(long + long + saveBar + tabs, "<style>html{scroll-behavior:smooth}</style>");
    await page.evaluate("window.scrollTo({ top: 300, behavior: 'instant' })");
    expect(await coveredControl(page)).not.toBeNull();
    expect(await page.evaluate("scrollY")).toBe(300);
  });
});

describe("what looks like it, but is fine", () => {
  const button = "<button>Save changes</button>";
  it.each([
    ["the page leaves room for the bar", `${long}${button}<div style="height:80px"></div>${tabs}`],
    ["the save bar stands above the tab bar", long + saveBar.replace("bottom:0", "bottom:64px") + tabs],
    ["only part of it is covered", `${long}<button style="display:block;height:120px;width:200px">Save</button>${tabs}`],
    ["what lies over it lets presses through", long + saveBar + tabs.replace("position:fixed", "pointer-events:none;position:fixed")],
    ["a dialog is open over it", `${button}${bar("inset:0;z-index:9", "<div role='dialog'>Welcome</div>")}`],
    ["a sheet is open over it", long + saveBar + bar("bottom:0;height:200px;z-index:30", "Pick a plan <button>OK</button>", "role='dialog'")],
    ["something covers most of the screen", button + bar("inset:0;z-index:9", "Loading")],
    ["a cookie banner lies over it", long + saveBar + bar("bottom:0;height:120px;z-index:30", "We use cookies <button>Accept</button>")],
    ["it is in a closed menu beside the screen", `<nav style="position:fixed;top:0;bottom:0;left:0;width:200px;transform:translateX(-100%)">${button}</nav>${long}${tabs}`],
    ["it is in a folded section behind the bar", `${long}<div style="height:0;overflow:hidden">${button}</div>${tabs}`],
    ["it is invisible", long + saveBar.replace("<div ", "<div data-x ").replace("z-index:10", "z-index:10;visibility:hidden") + tabs],
    ["it is a link that skips to the content", `<a href="#main" style="position:absolute;top:0">Skip</a>${bar("top:0;height:60px", "Shop")}${long}`],
    ["it is the box a styled switch draws over", `${long}<label style="position:relative;display:block;height:30px"><input type="checkbox" style="position:absolute"><span style="position:absolute;inset:0;background:#ccc">On</span></label><div style="height:90px"></div>${tabs}`],
    ["the bar slides away as people scroll", `${long}${button}${tabs}<script>addEventListener('scroll', () => { document.getElementById('tabs').style.transform = 'translateY(100%)' })</script>`],
    ["it scrolls out sideways from under a column that stays", table + long],
    ["it scrolls out sideways from under a link that stays at the end", chips + long],
    ["what lies over it has a button that may close it", `${long}<a href="/terms">Terms</a>${bar("bottom:0;height:80px;z-index:30", "Get our <a href='/app'>app</a> <button aria-label='Close'>x</button>")}`],
    ["what lies over it is closed by a link that leads nowhere", `${long}<a href="/terms">Terms</a>${bar("bottom:0;height:80px;z-index:30", "<a href='/sale'>Sale</a> <a href='#'>x</a>")}`],
    ["a privacy banner in any language lies over it", long + button + bar("bottom:0;height:120px;z-index:30", "نحن نهتم بخصوصيتك <button>قبول</button>")],
    ...[
      "Black Friday: 30% off <a href='/sale'>See plans</a> <span class='close' onclick='1'>×</span>",
      "<a href='/sale'>30% off</a> <a href='/app'>Get the app</a> <svg onclick='1' width=16 height=16><path d='M0 0L16 16'/></svg>",
      "<a href='/sale'>30% off</a> <a href='/app'>Get the app</a> <i onclick='1' style='display:inline-block;width:16px;height:16px'></i>",
      "<a href='/privacidad'>Privacidad</a> <a href='/mas'>Más información</a> <div onclick='1'>Aceptar</div>",
      "<nav>Install our app <button>Not now</button> <button>Install</button></nav>",
      "<nav><a href='/app'>Install our app</a> <a href='/why'>Why?</a> <button>Not now</button></nav>",
      "Saved. <a href='/x'>View</a>",
    ].map((inside): [string, string] => [`people may close it: ${inside}`, long + saveBar + bar("bottom:0;height:80px;z-index:30", inside)]),
    ["a cookie bar marked as a banner lies over it", long + saveBar + bar("bottom:0;height:80px;z-index:30", "Çerez kullanıyoruz <button>Kabul et</button>", "role='banner'")],
    ["a message lies over it", long + saveBar + bar("bottom:0;height:60px;z-index:30", "Saved!")],
    ["it waits behind the header until it's asked for", `${header("Search")}<div style="position:fixed;top:0;left:0;right:0;height:50px;z-index:4"><input placeholder="Search products"></div><div style="height:70px"></div>${long}`],
    ["nothing stays in place", `<div style="position:relative">${button}<div style="position:absolute;inset:0;background:#eee">Over</div></div>`],
  ])("%s", async (_, body) => {
    expect(await look(body)).toBeNull();
  });
});

it("reports it once a page, on a phone only, and gives the window back", async () => {
  const app = await startSmallApp((path) =>
    path === "/" ? { body: `<h1>Home</h1><a href="/settings">Settings</a>` } : path === "/settings" ? { body: `<h1>Settings</h1>${long}${saveBar}<style>@media (min-width:700px){#tabs{display:none}}</style>${tabs}` } : undefined,
  );
  const unit = testerUnits([]).at(-1)!;
  const session = await runSweep({ browser, origin: app.url, persona: unit.kind === "individual" ? unit.person : undefined! });
  const found = detectFindings([session]).filter((f) => f.kind === "covered");
  expect(found).toMatchObject([{ title: `"Save changes" on /settings is hidden behind another bar on a phone`, severity: "major", pagePath: "/settings" }]);
  await app.close();
}, 60_000);
