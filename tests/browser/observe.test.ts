import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { startFixture, type RunningFixture } from "../../fixture/server";
import { buildStepMessage } from "../../src/agent/prompt";
import { observe } from "../../src/browser/observe";

let fx: RunningFixture;
let browser: Browser;
let page: Page;

beforeAll(async () => {
  fx = await startFixture();
  browser = await chromium.launch();
  page = await browser.newPage();
});
afterAll(async () => {
  await browser.close();
  await fx.close();
});

it("never leaves two elements with the same id after the page changes (2026-10-16)", async () => {
  await page.goto("about:blank");
  await page.setContent(`<button id="a">Open menu</button><button id="b">Save</button>`);
  await observe(page);
  // The first button goes out of sight and a new one appears before it: ids shift on the next look.
  await page.evaluate(() => {
    document.getElementById("a")!.style.display = "none";
    document.body.insertAdjacentHTML("afterbegin", "<button>Cancel</button>");
  });
  await observe(page);
  const ids = await page.$$eval("[data-debutly-id]", (els) => els.map((e) => e.getAttribute("data-debutly-id")));
  expect(new Set(ids).size).toBe(ids.length);
});

it("gives each control the name and role the browser gives assistive technology", async () => {
  await page.goto("about:blank");
  await page.setContent(`<html lang="en"><body>
    <button><svg width="8" height="8"><title>Close dialog</title></svg></button>
    <button aria-hidden="true">Hidden save</button>
    <span id="team">Team name</span><input aria-labelledby="team">
    <button><svg width="8" height="8"></svg></button></body></html>`);
  const obs = await observe(page);
  expect(obs.elements.map((e) => e.ax)).toEqual([
    { name: "Close dialog", role: "button", hidden: false },
    { name: "", role: "none", hidden: true, ariaHidden: true },
    { name: "Team name", role: "textbox", hidden: false },
    { name: "", role: "button", hidden: false },
  ]);
});

it("reads the page's language, text direction and how much of its text is Arabic", async () => {
  await page.goto("about:blank");
  await page.setContent(`<html lang="ar" dir="rtl"><body><h1>إنشاء حساب</h1><p>ابدأ متجرك اليوم</p></body></html>`);
  expect(await observe(page)).toMatchObject({ lang: "ar", dir: "rtl", arabicShare: 1 });
  await page.setContent(`<html><body><p>Create an account</p></body></html>`);
  expect(await observe(page)).toMatchObject({ lang: "", dir: "ltr", arabicShare: 0 });
});

it("records what a keyboard can reach, what a placeholder alone names, and descriptions", async () => {
  await page.goto("about:blank");
  await page.setContent(`
    <label for="email-label-target">Email</label><input id="signup-email" placeholder="john@doe.com">
    <input placeholder="Search" aria-label="Search people">
    <button disabled>Go</button>
    <div role="button" tabindex="-1">Close</div>
    <button aria-describedby="sort-hint"><svg width="10" height="10"></svg></button><span id="sort-hint">Sort conversations</span>`);
  const { elements } = await observe(page);
  const byName = (name: string) => elements.find((e) => e.name === name)!;
  expect(byName("john@doe.com").nameFrom).toBe("placeholder");
  expect(byName("Search people").nameFrom).toBeUndefined();
  expect(byName("Go").disabled).toBe(true);
  expect(byName("Close").tabbable).toBe(false);
  expect(byName("Go").tabbable).toBeUndefined();
  const icon = elements.find((e) => e.tag === "button" && e.name === "")!;
  expect(icon.ax).toMatchObject({ name: "", description: "Sort conversations" });
});

it("notices a page that stops people zooming in", async () => {
  await page.goto("about:blank");
  await page.setContent(`<html><head><meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=0"></head><body>Hi</body></html>`);
  expect((await observe(page)).zoomBlocked).toBe("width=device-width, initial-scale=1, user-scalable=0");
  await page.setContent(`<html><head><meta name="viewport" content="width=device-width, maximum-scale=1.5"></head><body>Hi</body></html>`);
  expect((await observe(page)).zoomBlocked).toBe("width=device-width, maximum-scale=1.5");
  await page.setContent(`<html><head><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5"></head><body>Hi</body></html>`);
  expect((await observe(page)).zoomBlocked).toBe("");
});

it("takes the direction the Arabic text is laid out in, wherever the app sets it", async () => {
  await page.goto("about:blank");
  // An app that turns its own container right to left, as some single-page apps do.
  await page.setContent(`<html><body><div id="app" dir="rtl"><h1>المحادثات</h1><p>لا توجد محادثات نشطة</p></div></body></html>`);
  expect(await observe(page)).toMatchObject({ lang: "", dir: "rtl" });
  await page.setContent(`<html><body><div><h1>المحادثات</h1><p>لا توجد محادثات نشطة</p></div><p dir="rtl">English footer</p></body></html>`);
  expect(await observe(page)).toMatchObject({ dir: "ltr" });
});

it("names a field by the label wrapped around it, without the field's own text", async () => {
  await page.setContent(`
    <label>Bulk action <select><option>Archive</option><option>Delete</option></select></label>
    <label>Company name <input></label>
    <label><input type="checkbox"> Send me updates</label>`);
  const obs = await observe(page);
  expect(obs.elements.map((e) => e.name)).toEqual(["Bulk action", "Company name", "Send me updates"]);
});

it("lists interactive elements with roles and accessible names", async () => {
  await page.goto(`${fx.url}/signup`);
  const obs = await observe(page);
  expect(obs.title).toBe("Sign up - Fixturely");
  expect(obs.elements).toContainEqual(expect.objectContaining({ role: "link", name: "Pricing" }));
  expect(obs.elements).toContainEqual(expect.objectContaining({ role: "input:email", name: "Work email" }));
  expect(obs.elements).toContainEqual(expect.objectContaining({ role: "button", name: "Create account" }));
  expect(obs.text).toContain("Create your account");
});

it("exposes the unlabeled icon button with an empty name", async () => {
  await page.goto(`${fx.url}/dashboard`);
  const obs = await observe(page);
  expect(obs.elements).toContainEqual(expect.objectContaining({ role: "button", name: "" }));
});

it("skips hidden inputs", async () => {
  await page.goto(`${fx.url}/checkout?plan=solo`);
  const obs = await observe(page);
  expect(obs.elements.some((e) => e.role === "input:hidden")).toBe(false);
});

it("sees the options of an open custom dropdown", async () => {
  await page.goto(`${fx.url}/checkout?plan=solo`);
  await page.locator("#country").click();
  const obs = await observe(page);
  expect(obs.elements).toContainEqual(expect.objectContaining({ role: "combobox", name: "Billing country" }));
  expect(obs.elements).toContainEqual(expect.objectContaining({ role: "option", name: "United Kingdom" }));
});

it("falls back to the title tooltip for an icon-only button, as browsers do", async () => {
  await page.setContent(`<button title="Sign out"><svg width="8" height="8"></svg></button><button><svg width="8" height="8"></svg></button>`);
  const obs = await observe(page);
  expect(obs.elements.map((e) => e.name)).toEqual(["Sign out", ""]);
});

it("names a native select by its label and lists its options apart", async () => {
  await page.goto(`${fx.url}/signup`);
  const obs = await observe(page);
  expect(obs.elements).toContainEqual(
    expect.objectContaining({
      role: "select",
      name: "Team size",
      value: "Just me",
      options: ["Just me", "2-10 people", "11-50 people"],
    }),
  );
});

it("records what a field holds, and whether it is editable, ticked or open", async () => {
  await page.goto("about:blank");
  await page.setContent(`
    <label>Website <input value="www.shop.test" readonly></label>
    <label>Password <input type="password" value="secret-value"></label>
    <label><input type="checkbox" checked> I agree</label>
    <button aria-expanded="false">Account menu</button>
    <p>First line</p><p>Second   line</p>`);
  const obs = await observe(page);
  const byName = (name: string) => obs.elements.find((e) => e.name === name)!;
  expect(byName("Website")).toMatchObject({ value: "www.shop.test", readOnly: true });
  expect(byName("Password")).toMatchObject({ filled: true });
  expect(byName("Password").value).toBeUndefined();
  expect(byName("I agree")).toMatchObject({ checked: true });
  expect(byName("Account menu")).toMatchObject({ expanded: false });
  expect(obs.text).toContain("First line\nSecond line");
});

it("reads the icon a control with no text shows, from how icon sets name their icons", async () => {
  await page.goto("about:blank");
  await page.setContent(`
    <button><svg class="tabler-icon tabler-icon-dots-vertical" width="8" height="8"></svg></button>
    <button><span class="i-lucide-panel-left-close"></span></button>
    <button><svg width="8" height="8"><use href="/icons/sprite.svg#trash-2"></use></svg></button>
    <button><i class="fa-solid fa-bars"></i></button>
    <button><svg data-testid="SettingsIcon" width="8" height="8"></svg></button>
    <button><img src="/assets/bell-outline.svg" alt=""></button>
    <button class="icon-button"><svg width="8" height="8"></svg></button>
    <button><svg class="lucide lucide-plus" width="8" height="8"></svg> New</button>`);
  const { elements } = await observe(page);
  expect(elements.map((e) => e.icon)).toEqual(["dots vertical", "panel left close", "trash", "bars", "settings", "bell", undefined, undefined]);
});

it("lists text a sighted person can click though it is no control, like a title that turns into a field (2026-11-04)", async () => {
  await page.goto("about:blank");
  await page.setContent(`<style>.c { cursor: pointer }</style>
    <div class="c" onclick="this.outerHTML='<input aria-label=Name>'"><span>Untitled</span></div>
    <div class="c"><a href="/a">Open record</a> <span>12 notes</span></div>
    <label class="c">Remember me <input type="checkbox"></label>
    <div class="c">${"A long card description that runs on and on. ".repeat(3)}</div>
    <div class="c" aria-hidden="true">Collapsed menu entry</div>
    <p>Plain text</p>`);
  const obs = await observe(page);
  expect(obs.elements.map((e) => [e.role, e.name])).toEqual([
    ["clickable", "Untitled"],
    ["link", "Open record"],
    ["input:checkbox", "Remember me"],
    ["clickable", "Collapsed menu entry"],
  ]);
  expect(obs.elements[0]).toMatchObject({ tag: "div", tabbable: false });
  const { buildStepMessage } = await import("../../src/agent/prompt");
  expect(buildStepMessage(obs, [])).toContain('[0] clickable "Untitled"');
  // Read out as text, not offered as a control.
  expect(buildStepMessage(obs, [], { screenReader: true })).not.toContain("clickable");
  // A hidden menu entry no keyboard reaches is no "hidden but reachable" finding.
  const { detectFindings } = await import("../../src/detect/findings");
  const session = { agentId: "a", personaName: "A", goal: "g", outcome: "gave_up" as const, outcomeNote: "", steps: [{ index: 0, observation: obs, action: { type: "wait" as const }, reasoning: "", signals: [] }] };
  expect(detectFindings([session]).filter((f) => f.kind === "hidden_focus")).toEqual([]);
  const { execute } = await import("../../src/browser/execute");
  await execute(page, { type: "click", id: 0 }, obs, "http://a.test");
  expect((await observe(page)).elements[0]).toMatchObject({ role: "input:text", name: "Name" });
});

it("says what is open over the page: a dialog by its name, or an open dropdown list", async () => {
  await page.goto("about:blank");
  await page.setContent(`<button>Behind</button><div role="dialog" aria-modal="true" aria-labelledby="t"><h2 id="t">Welcome to Acme</h2><button>Skip</button></div>`);
  expect((await observe(page)).openLayer).toBe('a dialog ("Welcome to Acme")');
  await page.setContent(`<button role="combobox" aria-expanded="true">Industry</button><div role="listbox"><div role="option">Agency</div></div>`);
  expect((await observe(page)).openLayer).toBe("a dropdown list");
  await page.setContent(`<button aria-expanded="false">Menu</button><div role="dialog" style="display:none">Hidden</div>`);
  expect((await observe(page)).openLayer).toBeUndefined();
});

it("finds controls hidden from screen readers that Tab still reaches, and not while a dialog is open (2026-10-25)", async () => {
  const { detectFindings } = await import("../../src/detect/findings");
  const findingsFor = async () => {
    const obs = await observe(page);
    const session = { agentId: "a", personaName: "A", goal: "g", outcome: "gave_up" as const, outcomeNote: "", steps: [{ index: 0, observation: obs, action: { type: "wait" as const }, reasoning: "", signals: [] }] };
    return detectFindings([session]).filter((f) => f.kind === "hidden_focus");
  };
  await page.goto("about:blank");
  // A closed mobile menu, slid off screen and aria-hidden, its links still in the tab order.
  await page.setContent(`<button>Open menu</button><nav aria-hidden="true" style="position:fixed;left:-300px"><a href="/a">Dashboard</a><a href="/b">Analyse Job</a></nav>`);
  const [f] = await findingsFor();
  expect(f).toMatchObject({ severity: "major", wcag: ["4.1.2", "2.4.3"] });
  expect(f.title).toMatch(/^2 controls on \S+ are hidden from screen readers but reachable with Tab$/);
  expect(f.detail).toContain('("Dashboard", "Analyse Job")');
  // Made inert, as it should be: nothing to report.
  await page.setContent(`<button>Open menu</button><nav aria-hidden="true" inert style="position:fixed;left:-300px"><a href="/a">Dashboard</a></nav>`);
  expect(await findingsFor()).toEqual([]);
  // A modal hides the page behind it on purpose.
  await page.setContent(`<div aria-hidden="true"><a href="/a">Dashboard</a></div><div role="dialog" aria-modal="true" aria-label="Welcome"><button>Skip</button></div>`);
  expect(await findingsFor()).toEqual([]);
});

it("says when it shows only the start of a field or of a page, so nobody takes it for the app's own limit (2026-12-25)", async () => {
  const page = await browser.newPage();
  const name = "The Saint Bartholomew Community Tool and Toy Lending Library of Upper Wibbleswick-on-Sea";
  await page.setContent(`<label>Name <input value="${name}"></label><label>Notes <textarea>${"n".repeat(230)}</textarea></label><p>${"word ".repeat(100)}</p>`);
  const obs = await observe(page, 300);
  expect(obs.elements.map((e) => [e.value?.length, e.valueCut])).toEqual([[name.length, undefined], [200, 30]]);
  expect(obs.text).toHaveLength(300);
  expect(obs.textCut).toBeGreaterThan(150);
  const message = buildStepMessage(obs, []);
  expect(message).toContain(`holds "${name}"`);
  expect(message).toContain("and 30 more characters");
  expect(message).toMatch(/\(The page goes on: \d+ more characters, left out here\.\)/);
  await page.close();
});
