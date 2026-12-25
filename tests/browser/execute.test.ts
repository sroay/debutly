import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { startFixture, type RunningFixture } from "../../fixture/server";
import { observe } from "../../src/browser/observe";
import { COVERED, execute, isLocalTestHost, NOT_BY_KEYBOARD } from "../../src/browser/execute";

// The app's address for the refusal tests: a hosted site, which the guard protects. The fixture is
// local, and a local test app may have its Delete clicked (see "allows the destructive click").
const HOSTED_APP = "https://app.example.com";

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

// setContent keeps the window and whatever earlier tests set on it, so each page starts fresh.
const show = async (html: string) => {
  await page.goto("about:blank");
  await page.setContent(html);
};

const idOf = (elements: { id: number; name: string }[], name: string) => {
  const el = elements.find((e) => e.name === name);
  if (!el) throw new Error(`no element named ${name}`);
  return el.id;
};

it("clicks links by id", async () => {
  await page.goto(fx.url);
  const obs = await observe(page);
  const result = await execute(page, { type: "click", id: idOf(obs.elements, "Pricing") }, obs, fx.url);
  expect(result).toEqual({});
  expect(new URL(page.url()).pathname).toBe("/pricing");
});

it("fills inputs by id", async () => {
  await page.goto(`${fx.url}/signup`);
  const obs = await observe(page);
  await execute(page, { type: "fill", id: idOf(obs.elements, "Work email"), text: "a@example.com" }, obs, fx.url);
  expect(await page.inputValue("#email")).toBe("a@example.com");
});

it("allows the destructive click on a local test app, as the guard does not protect it", async () => {
  await page.goto(`${fx.url}/dashboard`);
  const obs = await observe(page);
  const result = await execute(page, { type: "click", id: idOf(obs.elements, "Delete workspace") }, obs, fx.url);
  expect(result.blocked).toBeUndefined();
  expect(fx.state.workspaceDeleted).toBe(true);
  fx.state.workspaceDeleted = false; // the refusal tests below expect the workspace still there
});

it("refuses the destructive click when the page is off the local app's origin, even if the app is local", async () => {
  await show(`<button onclick="window.deleted=true">Delete workspace</button>`);
  const obs = await observe(page);
  const result = await execute(page, { type: "click", id: idOf(obs.elements, "Delete workspace") }, obs, fx.url);
  expect(result.blocked).toMatch(/destructive action refused/);
  expect(await page.evaluate(() => (window as unknown as { deleted?: boolean }).deleted)).toBeUndefined();
});

it("counts localhost, 127.0.0.1, [::1], .localhost and .test as local test apps, and no other host", () => {
  for (const origin of ["http://localhost:4100", "http://127.0.0.1:3000", "http://[::1]:3000", "http://app.localhost:3000", "https://staging.example.test"]) {
    expect(isLocalTestHost(origin), origin).toBe(true);
  }
  for (const origin of ["https://app.example.com", "https://staging.example.com", "http://192.168.1.5:3000", "http://localhost.example.com", "https://example.com/?host=localhost", "not a url"]) {
    expect(isLocalTestHost(origin), origin).toBe(false);
  }
});

it("refuses off-origin navigation", async () => {
  const obs = await observe(page);
  const result = await execute(page, { type: "goto", path: "https://example.com/" }, obs, fx.url);
  expect(result.blocked).toMatch(/off-origin/);
});

it("refuses destructive clicks and never reaches the server", async () => {
  await page.goto(`${fx.url}/dashboard`);
  const obs = await observe(page);
  const result = await execute(page, { type: "click", id: idOf(obs.elements, "Delete workspace") }, obs, HOSTED_APP);
  expect(result.blocked).toMatch(/destructive/);
  expect(fx.state.workspaceDeleted).toBe(false);
});

it("refuses an upload aimed at a destructive button", async () => {
  await page.goto(`${fx.url}/dashboard`);
  const obs = await observe(page);
  const result = await execute(page, { type: "upload", id: idOf(obs.elements, "Delete workspace") }, obs, HOSTED_APP);
  expect(result.blocked).toMatch(/destructive/);
  expect(fx.state.workspaceDeleted).toBe(false);
});

it("refuses a destructive option in a custom dropdown, and leaves the dropdown closed", async () => {
  await show(`
    <span id="l">Account actions</span>
    <button id="t" role="combobox" aria-labelledby="l" aria-expanded="false" aria-controls="m"
      onclick="m.hidden = !m.hidden; this.setAttribute(aria-expanded, String(!m.hidden))">Choose</button>
    <ul id="m" role="listbox" hidden>
      <li role="option" onclick="m.hidden = true">Rename account</li>
      <li role="option" onclick="window.deleted = true; m.hidden = true">Delete account</li>
    </ul>
    <script>document.addEventListener("keydown", (e) => { if (e.key === "Escape") m.hidden = true; });</script>`);
  const obs = await observe(page);
  const result = await execute(page, { type: "fill", id: idOf(obs.elements, "Account actions"), text: "Delete account" }, obs, HOSTED_APP);
  expect(result.blocked).toMatch(/destructive/);
  expect(await page.evaluate(() => (window as unknown as { deleted?: boolean }).deleted)).toBeUndefined();
  expect(await page.locator("#m").isHidden()).toBe(true);
});

it("refuses a destructive option in a native select, and still chooses harmless ones", async () => {
  await show(`
    <label>Bulk action <select onchange="window.changed = this.value">
      <option>Choose…</option><option>Archive</option><option>Delete account</option>
    </select></label>`);
  const obs = await observe(page);
  const id = idOf(obs.elements, "Bulk action");
  expect((await execute(page, { type: "fill", id, text: "Delete account" }, obs, HOSTED_APP)).blocked).toMatch(/destructive/);
  expect(await page.evaluate(() => (window as unknown as { changed?: string }).changed)).toBeUndefined();
  expect(await execute(page, { type: "fill", id, text: "Archive" }, obs, fx.url)).toEqual({});
  expect(await page.evaluate(() => (window as unknown as { changed?: string }).changed)).toBe("Archive");
});

it("refuses Enter on a focused destructive button", async () => {
  await page.goto(`${fx.url}/dashboard`);
  await page.getByRole("button", { name: "Delete workspace" }).focus();
  const obs = await observe(page);
  expect((await execute(page, { type: "press", key: "Enter" }, obs, HOSTED_APP)).blocked).toMatch(/destructive/);
  expect(fx.state.workspaceDeleted).toBe(false);
});

it("refuses Enter in a field whose form a destructive button submits, but submits other forms", async () => {
  const form = (button: string) => `
    <form onsubmit="window.sent = true; return false">
      <input aria-label="Confirm"><button>${button}</button>
    </form>`;
  await show(form("Delete account"));
  await page.getByLabel("Confirm").focus();
  let obs = await observe(page);
  expect((await execute(page, { type: "press", key: "Enter" }, obs, HOSTED_APP)).blocked).toMatch(/destructive/);
  expect(await page.evaluate(() => (window as unknown as { sent?: boolean }).sent)).toBeUndefined();

  await show(form("Sign up"));
  await page.getByLabel("Confirm").focus();
  obs = await observe(page);
  expect(await execute(page, { type: "press", key: "Enter" }, obs, fx.url)).toEqual({});
  expect(await page.evaluate(() => (window as unknown as { sent?: boolean }).sent)).toBe(true);
});

it("refuses an arrow key that would move a focused select onto a destructive option", async () => {
  await show(`<label>Bulk action <select><option>Archive</option><option>Delete account</option></select></label>`);
  await page.getByLabel("Bulk action").focus();
  const obs = await observe(page);
  expect((await execute(page, { type: "press", key: "ArrowDown" }, obs, HOSTED_APP)).blocked).toMatch(/destructive/);
  expect(await page.getByLabel("Bulk action").inputValue()).toBe("Archive");
});

it("refuses Enter where the form's default button is destructive, wherever it sits", async () => {
  const sent = () => page.evaluate(() => (window as unknown as { sent?: boolean }).sent);
  // The default button can sit outside the form, joined to it by form="…".
  await show(`
    <form id="f" onsubmit="window.sent = true; return false"><input aria-label="Confirm"></form>
    <button form="f">Delete account</button>`);
  await page.getByLabel("Confirm").focus();
  let obs = await observe(page);
  expect((await execute(page, { type: "press", key: "Enter" }, obs, HOSTED_APP)).blocked).toMatch(/destructive/);
  expect(await sent()).toBeUndefined();
  // With no button, Enter still submits a one-field form: judge it by where it goes.
  await show(`<form action="/account/delete" onsubmit="window.sent = true; return false"><input aria-label="Confirm"></form>`);
  await page.getByLabel("Confirm").focus();
  obs = await observe(page);
  expect((await execute(page, { type: "press", key: "Enter" }, obs, HOSTED_APP)).blocked).toMatch(/destructive/);
  expect(await sent()).toBeUndefined();
});

it("refuses Enter on a combobox whose highlighted option is destructive", async () => {
  await show(`
    <input role="combobox" aria-label="Actions" aria-controls="l" aria-activedescendant="o2"
      onkeydown="if (event.key === 'Enter') window.chosen = document.getElementById(this.getAttribute('aria-activedescendant')).textContent">
    <ul id="l" role="listbox"><li id="o1" role="option">Rename</li><li id="o2" role="option">Delete account</li></ul>`);
  await page.getByLabel("Actions").focus();
  const obs = await observe(page);
  expect((await execute(page, { type: "press", key: "Enter" }, obs, HOSTED_APP)).blocked).toMatch(/destructive/);
  expect(await page.evaluate(() => (window as unknown as { chosen?: string }).chosen)).toBeUndefined();
});

it("judges a focused button by the name agents see, not just its text", async () => {
  await show(`<span id="n">Delete account</span><button aria-labelledby="n" onclick="window.clicked = true">Go</button>`);
  await page.getByRole("button").focus();
  const obs = await observe(page);
  expect((await execute(page, { type: "press", key: "Enter" }, obs, HOSTED_APP)).blocked).toMatch(/destructive/);
  expect(await page.evaluate(() => (window as unknown as { clicked?: boolean }).clicked)).toBeUndefined();
});

it("presses Enter with nothing focused even when the page mentions deleting", async () => {
  await show(`<p>You can delete your account in settings.</p>`);
  const obs = await observe(page);
  expect(await execute(page, { type: "press", key: "Enter" }, obs, fx.url)).toEqual({});
});

it("reports unknown element ids as errors", async () => {
  const obs = await observe(page);
  const result = await execute(page, { type: "click", id: 9999 }, obs, fx.url);
  expect(result.error).toMatch(/no element/);
});

it("picks an option from a custom dropdown", async () => {
  await page.goto(`${fx.url}/checkout?plan=solo`);
  let obs = await observe(page);
  await execute(page, { type: "click", id: idOf(obs.elements, "Billing country") }, obs, fx.url);
  obs = await observe(page);
  expect(await execute(page, { type: "click", id: idOf(obs.elements, "India") }, obs, fx.url)).toEqual({});
  expect(await page.inputValue("#country-value")).toBe("IN");
});

it("presses Escape to close a popup", async () => {
  await page.goto(`${fx.url}/checkout?plan=solo`);
  let obs = await observe(page);
  await execute(page, { type: "click", id: idOf(obs.elements, "Billing country") }, obs, fx.url);
  obs = await observe(page);
  expect(await execute(page, { type: "press", key: "Escape" }, obs, fx.url)).toEqual({});
  expect(await page.locator("#country-list").isHidden()).toBe(true);
});

it("says when a click fails because something else covers the element", async () => {
  await show(
    `<button>Invite Team Member</button><div class="getting-started" style="position:fixed;inset:0;background:transparent">Getting started</div>`,
  );
  const obs = await observe(page);
  const result = await execute(page, { type: "click", id: idOf(obs.elements, "Invite Team Member") }, obs, fx.url);
  expect(result.error).toMatch(/^another element covers it: <div class="getting-started"/);
}, 15_000);

it("says when a click fails because the element is disabled", async () => {
  await show(`<button disabled>Invite Team Member</button>`);
  const obs = await observe(page);
  const result = await execute(page, { type: "click", id: idOf(obs.elements, "Invite Team Member") }, obs, fx.url);
  expect(result.error).toBe("the element is disabled");
}, 15_000);

it("says when a field can't be typed in until its edit button is pressed", async () => {
  await show(`<label>Website <input readonly placeholder="www.example.com"></label><button><svg width="12" height="12"></svg></button>`);
  const obs = await observe(page);
  const result = await execute(page, { type: "fill", id: idOf(obs.elements, "Website"), text: "www.shop.ae" }, obs, fx.url);
  expect(result.error).toBe("the field is read-only, so it can't be typed in yet; there may be a button to edit it");
}, 15_000);

it("says when a link is off the screen, in a menu that is closed", async () => {
  await show(
    `<nav style="position:fixed;left:0;top:0;width:200px;height:100vh;transform:translateX(-100%)"><a href="#settings">Settings</a></nav>` +
      `<button aria-label="Open menu">☰</button>`,
  );
  const obs = await observe(page);
  const result = await execute(page, { type: "click", id: idOf(obs.elements, "Settings") }, obs, fx.url);
  expect(result.error).toBe("it is off the screen, perhaps in a menu or panel that is closed; open that first");
}, 15_000);

it("clicks the visible part of a partly covered element, like a person would", async () => {
  await show(
    `<button style="width:400px;height:40px" onclick="document.body.dataset.clicked='yes'">Invite Team Member</button>` +
      `<div style="position:fixed;left:180px;top:0;width:500px;height:120px;background:#eee">Getting started</div>`,
  );
  const obs = await observe(page);
  const result = await execute(page, { type: "click", id: idOf(obs.elements, "Invite Team Member") }, obs, fx.url);
  expect(result.error).toBeUndefined();
  expect(await page.evaluate(() => document.body.dataset.clicked)).toBe("yes");
}, 15_000);

it("clicks clickable text on its text, where a field row opens only from its value (2026-11-04)", async () => {
  await show(`<style>.row { cursor: pointer; display: flex; justify-content: space-between; width: 400px }</style>
    <div class="row"><span>Job title</span><span onclick="this.replaceWith(Object.assign(document.createElement('input'), { ariaLabel: 'Job title' }))">Add a job title</span></div>`);
  const obs = await observe(page);
  expect(obs.elements.map((e) => [e.role, e.name])).toEqual([["clickable", "Job title Add a job title"]]);
  expect(await execute(page, { type: "click", id: 0 }, obs, fx.url)).toEqual({});
  expect((await observe(page)).elements).toContainEqual(expect.objectContaining({ role: "input:text", name: "Job title" }));
});

it("waits a few seconds when the agent chooses to", async () => {
  await page.goto(`${fx.url}/signup`);
  const obs = await observe(page);
  const started = Date.now();
  expect(await execute(page, { type: "wait" }, obs, fx.url)).toEqual({});
  expect(Date.now() - started).toBeGreaterThanOrEqual(3_000);
});

it("chooses a native select's option by its label", async () => {
  await page.goto(`${fx.url}/signup`);
  const obs = await observe(page);
  const result = await execute(page, { type: "fill", id: idOf(obs.elements, "Team size"), text: "11-50" }, obs, fx.url);
  expect(result).toEqual({});
  expect(await page.inputValue("#team-size")).toBe("11-50 people");
});

it("says which options a select has when the agent asks for one it lacks", async () => {
  const obs = await observe(page);
  const result = await execute(page, { type: "fill", id: idOf(obs.elements, "Team size"), text: "200+" }, obs, fx.url);
  expect(result.error).toBe('no option "200+"; the options are "Just me", "2-10 people", "11-50 people"');
});

it("picks a custom dropdown's option by name: opens it and clicks the option, as a person does", async () => {
  await page.goto(`${fx.url}/checkout?plan=solo`);
  const obs = await observe(page);
  const result = await execute(page, { type: "fill", id: idOf(obs.elements, "Billing country"), text: "india" }, obs, fx.url);
  expect(result).toEqual({});
  expect(await page.inputValue("#country-value")).toBe("IN");
  expect(await page.locator("#country-list").isHidden()).toBe(true);
});

it("says which options a custom dropdown has, and closes it, when the agent asks for one it lacks", async () => {
  await page.goto(`${fx.url}/checkout?plan=solo`);
  const obs = await observe(page);
  const result = await execute(page, { type: "fill", id: idOf(obs.elements, "Billing country"), text: "France" }, obs, fx.url);
  expect(result.error).toBe('no option "France"; the options are "United Kingdom", "United States", "India"');
  expect(await page.locator("#country-list").isHidden()).toBe(true);
});

it("uploads a sample photo to a file field, and a sample CV through a button in front of a hidden one", async () => {
  await page.goto(`${fx.url}/upload`);
  const obs = await observe(page);
  expect(obs.elements).toContainEqual(expect.objectContaining({ role: "input:file", name: "Profile photo" }));
  // The hidden field behind the button is listed too: files can be attached to it.
  expect(obs.elements).toContainEqual(expect.objectContaining({ role: "input:file", name: "file upload (.pdf,.doc,.docx)" }));
  expect(await execute(page, { type: "upload", id: idOf(obs.elements, "Profile photo") }, obs, fx.url)).toEqual({});
  expect(await execute(page, { type: "upload", id: idOf(obs.elements, "Upload your CV") }, obs, fx.url)).toEqual({});
  const chosen = await page.locator("#chosen li").allTextContents();
  expect(chosen[0]).toMatch(/^photo: sample-photo\.png image\/png \d+$/);
  expect(chosen[1]).toMatch(/^cv: sample-cv\.pdf application\/pdf \d+$/);
});

it("uploads the CV the agent wrote, and in Arabic too, but still a photo where it asked for one (2026-12-25)", async () => {
  await page.goto(`${fx.url}/upload`);
  const obs = await observe(page);
  const cv = idOf(obs.elements, "Upload your CV");
  for (const text of ["Grace Hall\nStaff nurse, Bristol", "ليلى حداد\nممرضة"]) expect(await execute(page, { type: "upload", id: cv, text }, obs, fx.url)).toEqual({});
  expect(await execute(page, { type: "upload", id: idOf(obs.elements, "Profile photo"), file: "photo", text: "me" }, obs, fx.url)).toEqual({});
  const chosen = await page.locator("#chosen li").allTextContents();
  expect(chosen.slice(0, 2)).toEqual([expect.stringMatching(/^cv: my-document\.pdf application\/pdf \d+$/), expect.stringMatching(/^cv: my-document\.pdf application\/pdf \d{4,}$/)]);
  expect(chosen[2]).toMatch(/^photo: sample-photo\.png/);
});

it("says so when what the agent clicked to upload opens no file picker", async () => {
  await page.goto(`${fx.url}/upload`);
  const obs = await observe(page);
  const result = await execute(page, { type: "upload", id: idOf(obs.elements, "Does nothing") }, obs, fx.url);
  expect(result.error).toBe("clicking it opened no file picker");
});

it("tells the agent a dialog is open when its backdrop takes the click, and keeps a fixed bar over a button a finding (2026-11-04)", async () => {
  // A welcome dialog over the dashboard: its backdrop fills the window.
  await show(`<a href="#" id="add">Add competitors</a>
    <div style="position:fixed;inset:0;background:rgba(0,0,0,.8)"></div>
    <div role="dialog" aria-modal="true" aria-label="Welcome" style="position:fixed;top:20px;left:20px;background:#fff"><button>Skip</button></div>`);
  let obs = await observe(page);
  const behind = await execute(page, { type: "click", id: idOf(obs.elements, "Add competitors") }, obs, fx.url);
  expect(behind.error).toBe('a dialog ("Welcome") is open over the page and takes the click: finish it, choose from it or close it (Escape, or its close button) first');

  // A bottom bar fixed over the dialog's button is part of the page: still "something covers it".
  await show(`<div style="height:300px"></div><button id="next" style="position:absolute;top:350px;width:200px;height:40px">Next</button>
    <nav aria-label="Main" style="position:fixed;left:0;right:0;top:330px;height:80px;background:#000"></nav>`);
  obs = await observe(page);
  const bar = await execute(page, { type: "click", id: idOf(obs.elements, "Next") }, obs, fx.url);
  expect(bar.error).toMatch(new RegExp("^" + COVERED));
}, 30_000);

it("doesn't call a dropdown's own open list over it hidden focus", async () => {
  await show(`<button role="combobox" aria-expanded="true" style="position:absolute;top:10px;left:10px;width:200px;height:30px">Industry</button>
    <div role="listbox" style="position:absolute;top:0;left:0;width:260px;height:120px;background:#fff"><div role="option">SaaS / Software</div></div>`);
  await page.addStyleTag({ content: "[role=listbox]{z-index:10}" });
  const obs = await observe(page);
  const result = await execute(page, { type: "click", id: idOf(obs.elements, "Industry") }, obs, fx.url, undefined, { keyboard: true });
  expect(result.focusObscured).toBeUndefined();
});

describe("keyboard only, as the screen-reader agent works", () => {
  const keyboard = { keyboard: true };

  it("tries Space when Enter does nothing on a button, as a keyboard user would, and says so (2026-10-25)", async () => {
    // Like Twenty's set-up "Continue": a page-wide key handler swallows Enter. On a page no key has
    // been pressed on yet.
    const fresh = await browser.newPage();
    await fresh.setContent(`<label>Job title <input value="Founder"></label>
      <button onclick="document.body.dataset.clicks = String(Number(document.body.dataset.clicks || 0) + 1); document.body.append('Next step')">Continue</button>
      <script>document.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); }, true);</script>`);
    let obs = await observe(fresh);
    expect(await execute(fresh, { type: "click", id: idOf(obs.elements, "Continue") }, obs, fx.url, undefined, keyboard)).toEqual({ enterIgnored: true });
    expect(await fresh.evaluate(() => document.body.dataset.clicks)).toBe("1");
    await fresh.close();

    // An ordinary button goes on with Enter, once, and Space is never pressed.
    await show(`<button onclick="document.body.dataset.clicks = String(Number(document.body.dataset.clicks || 0) + 1); document.body.append('Saved')">Save</button>`);
    obs = await observe(page);
    expect(await execute(page, { type: "click", id: idOf(obs.elements, "Save") }, obs, fx.url, undefined, keyboard)).toEqual({});
    expect(await page.evaluate(() => document.body.dataset.clicks)).toBe("1");

    // A toggle whose change is only how it looks is pressed once too, not switched on and back off.
    await show(`<button aria-pressed="false" onclick="this.setAttribute('aria-pressed', String(this.getAttribute('aria-pressed') !== 'true')); this.style.background = this.getAttribute('aria-pressed') === 'true' ? 'black' : ''">Mute</button>`);
    obs = await observe(page);
    expect(await execute(page, { type: "click", id: idOf(obs.elements, "Mute") }, obs, fx.url, undefined, keyboard)).toEqual({});
    expect(await page.locator("button").getAttribute("aria-pressed")).toBe("true");
  });

  it("refuses Space on a destructive button, as it refuses Enter, image buttons too", async () => {
    await show(`<button id="del" onclick="document.body.dataset.deleted = 'yes'">Delete workspace</button>
      <form onsubmit="event.preventDefault(); document.body.dataset.deleted = 'yes'"><input id="img" type="image" alt="Delete account" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="8" height="8"></form>`);
    const obs = await observe(page);
    for (const id of ["#del", "#img"]) {
      await page.focus(id);
      expect((await execute(page, { type: "press", key: "Space" }, obs, HOSTED_APP)).blocked).toMatch(/^destructive action refused/);
    }
    expect(await page.evaluate(() => document.body.dataset.deleted)).toBeUndefined();
  });

  it("never presses Space on something Enter moved focus to unseen", async () => {
    // Enter is swallowed and focus moves, with no visible ring, to a button the agent never chose.
    await show(`<style>button:focus, button:focus-visible { outline: none }</style>
      <button id="go">Continue</button>
      <button id="del" onclick="document.body.dataset.deleted = 'yes'">Delete workspace</button>
      <script>document.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); document.getElementById('del').focus(); } }, true);</script>`);
    const obs = await observe(page);
    expect(await execute(page, { type: "click", id: idOf(obs.elements, "Continue") }, obs, fx.url, undefined, keyboard)).toEqual({});
    expect(await page.evaluate(() => document.body.dataset.deleted)).toBeUndefined();
  });

  it("says a disabled control is disabled, rather than pressing Enter wherever focus was (2026-10-24)", async () => {
    // The password missed a special character, so "Create account" stayed disabled.
    await show(`<form onsubmit="event.preventDefault(); document.body.dataset.sent = 'yes'">
      <label>Password <input type="password"></label>
      <button disabled>Create account</button>
      <div role="button" tabindex="0" aria-disabled="true">Next</div></form>`);
    await page.focus("input");
    const obs = await observe(page);
    for (const name of ["Create account", "Next"]) {
      expect(await execute(page, { type: "click", id: idOf(obs.elements, name) }, obs, fx.url, undefined, keyboard)).toEqual({ error: "the element is disabled" });
    }
    expect(await page.evaluate(() => document.body.dataset.sent)).toBeUndefined();
  });

  it("presses a button by focusing it and pressing Enter, and ticks a checkbox with Space", async () => {
    await show(`<button onclick="document.body.dataset.saved = 'yes'">Save</button>
      <label><input type="checkbox" id="news"> Send me news</label>`);
    const obs = await observe(page);
    expect(await execute(page, { type: "click", id: idOf(obs.elements, "Save") }, obs, fx.url, undefined, keyboard)).toEqual({});
    expect(await page.evaluate(() => document.body.dataset.saved)).toBe("yes");
    expect(await execute(page, { type: "click", id: idOf(obs.elements, "Send me news") }, obs, fx.url, undefined, keyboard)).toEqual({});
    expect(await page.isChecked("#news")).toBe(true);
  });

  it("can't use a control that isn't in the tab order, and says so", async () => {
    await show(`<span role="button" onclick="document.body.dataset.saved = 'yes'">Save</span>
      <button tabindex="-1">Skip me</button>`);
    const obs = await observe(page);
    const result = await execute(page, { type: "click", id: idOf(obs.elements, "Save") }, obs, fx.url, undefined, keyboard);
    expect(result.error).toBe(`${NOT_BY_KEYBOARD}: it isn't in the tab order`);
    expect(await page.evaluate(() => document.body.dataset.saved)).toBeUndefined();
    expect((await execute(page, { type: "click", id: idOf(obs.elements, "Skip me") }, obs, fx.url, undefined, keyboard)).error).toMatch(/^can't be reached with the keyboard/);
    // With a mouse it works.
    expect(await execute(page, { type: "click", id: idOf(obs.elements, "Save") }, obs, fx.url)).toEqual({});
  });

  it("types into a field it can tab to, and focuses a field it clicks without submitting the form", async () => {
    await show(`<form onsubmit="event.preventDefault(); document.body.dataset.sent = 'yes'"><label>Name <input id="name"></label><button>Send</button></form>`);
    const obs = await observe(page);
    expect(await execute(page, { type: "click", id: idOf(obs.elements, "Name") }, obs, fx.url, undefined, keyboard)).toEqual({});
    expect(await page.evaluate(() => document.body.dataset.sent)).toBeUndefined();
    expect(await execute(page, { type: "fill", id: idOf(obs.elements, "Name"), text: "Amal" }, obs, fx.url, undefined, keyboard)).toEqual({});
    expect(await page.inputValue("#name")).toBe("Amal");
  });

  it("notices when the focused control is entirely hidden behind something, and still presses it", async () => {
    await show(`<div style="height:1200px"></div>
      <button id="pay" onclick="document.body.dataset.paid = 'yes'">Pay</button>
      <div style="position:fixed;left:0;right:0;bottom:0;height:200px;background:#fff" class="cookie-bar">We use cookies</div>
      <script>scrollTo(0, document.body.scrollHeight)</script>`);
    const obs = await observe(page);
    const result = await execute(page, { type: "click", id: idOf(obs.elements, "Pay") }, obs, fx.url, undefined, keyboard);
    expect(result.focusObscured).toMatch(/^div\.cookie-bar/);
    expect(await page.evaluate(() => document.body.dataset.paid)).toBe("yes");
  });
});

it("refuses a control whose browser-given name is destructive, though Debutly's own reading finds no name", async () => {
  await show(`<button id="del" onclick="document.body.dataset.deleted = 'yes'"><img alt="Delete workspace" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="8" height="8"></button>`);
  const obs = await observe(page);
  const el = obs.elements.find((e) => e.ax?.name === "Delete workspace")!;
  expect(el.name).toBe("");
  for (const opts of [{}, { keyboard: true }]) {
    const result = await execute(page, { type: "click", id: el.id }, obs, HOSTED_APP, undefined, opts);
    expect(result.blocked).toBe('destructive action refused: "Delete workspace"');
  }
  await page.focus("#del");
  expect((await execute(page, { type: "press", key: "Enter" }, obs, HOSTED_APP)).blocked).toMatch(/^destructive action refused/);
  expect(await page.evaluate(() => document.body.dataset.deleted)).toBeUndefined();
});

it("tells the agent about an open menu by the backdrop that dims the page, though the menu isn't marked as a dialog", async () => {
  // A mobile menu: a drawer and a dimming backdrop, neither with a dialog role.
  await show(`<button style="position:absolute;left:400px;top:100px">Add</button><div style="position:fixed;inset:0;background:rgba(20,20,20,.45)"></div><aside style="position:fixed;top:0;left:0;width:200px;height:100%;background:#111"><a href="#">Analyse Job</a></aside>`);
  const obs = await observe(page);
  const result = await execute(page, { type: "click", id: idOf(obs.elements, "Add") }, obs, fx.url);
  expect(result.error).toBe("something (its backdrop dims the page) is open over the page and takes the click: finish it, choose from it or close it (Escape, or its close button) first");
}, 15_000);

it("hears what the browser's own bubble says when a submit finds a field invalid (2026-10-25)", async () => {
  // A 7-letter password where 8 are needed: the browser stops the form with a bubble the page's text doesn't have.
  await show(`<form onsubmit="event.preventDefault(); document.body.dataset.sent = 'yes'">
    <input type="password" placeholder="Password (min 8 chars)" minlength="8" required>
    <button>Create account</button></form>`);
  let obs = await observe(page);
  await execute(page, { type: "fill", id: idOf(obs.elements, "Password (min 8 chars)"), text: "Raj1234" }, obs, fx.url);
  obs = await observe(page);
  const result = await execute(page, { type: "click", id: idOf(obs.elements, "Create account") }, obs, fx.url);
  expect(result.invalid).toHaveLength(1);
  expect(result.invalid![0]).toMatch(/^"Password \(min 8 chars\)": Please lengthen this text to 8 characters or more/);
  expect(await page.evaluate(() => document.body.dataset.sent)).toBeUndefined();
  // Once put right, nothing is said.
  await execute(page, { type: "fill", id: idOf(obs.elements, "Password (min 8 chars)"), text: "Raj12345!" }, obs, fx.url);
  expect((await execute(page, { type: "click", id: idOf(obs.elements, "Create account") }, obs, fx.url)).invalid).toBeUndefined();
}, 30_000);

it("doesn't say a button did nothing when what it did is outside the page: a dialog, a download, a new tab, the browser's own bubble", async () => {
  await page.context().route("https://help.example/**", (r) => r.fulfill({ contentType: "text/html", body: "Help" }));
  await show(`<button onclick="alert('Saved')">Save</button>
    <button onclick="const a = document.createElement('a'); a.href = window.URL.createObjectURL(new Blob(['a,b'])); a.download = 'list.csv'; a.click()">Export CSV</button>
    <button onclick="window.open('https://help.example/', '_blank', 'noopener')">Help</button>
    <button>Dead</button>
    <form onsubmit="event.preventDefault()"><input type="password" aria-label="Password" minlength="8" required><button>Sign up</button></form>`);
  let obs = await observe(page);
  const press = async (name: string) => execute(page, { type: "click", id: idOf(obs.elements, name) }, obs, fx.url, undefined, { requests: () => 0 });
  expect((await press("Dead")).noEffect).toBe(true);
  // Nothing else is listening here, and the dialog must not be left open.
  expect((await press("Save")).noEffect).toBeUndefined();
  expect((await press("Export CSV")).noEffect).toBeUndefined();
  expect((await press("Help")).noEffect).toBeUndefined();
  await execute(page, { type: "fill", id: idOf(obs.elements, "Password"), text: "Raj1234" }, obs, fx.url);
  obs = await observe(page);
  // The focus is on the field already, and the browser leaves it there.
  const refused = await press("Sign up");
  expect(refused.invalid?.[0]).toMatch(/lengthen/);
  expect(refused.noEffect).toBeUndefined();
  for (const tab of page.context().pages()) if (tab !== page) await tab.close();
  await page.context().unroute("https://help.example/**");
}, 30_000);

describe("a press whose effect the page's elements don't show", () => {
  const press = async (html: string, name: string) => {
    await page.goto(fx.url); // a secure address, which the clipboard needs
    await page.setContent(html);
    const obs = await observe(page);
    return (await execute(page, { type: "click", id: idOf(obs.elements, name) }, obs, fx.url, undefined, { requests: () => 0 })).noEffect;
  };
  const list = `<div id="list" style="overflow:auto;width:200px;height:40px"><div style="width:2000px;height:900px">Items</div></div>`;

  it.each([
    ["scrolls a list", `document.getElementById('list').scrollBy({ left: 280 })`],
    ["goes to the top, from the top", "window.scrollTo({ top: 0 })"],
    ["prints", "window.print()"],
    ["plays a sound", "new Audio('/none.wav').play().catch(() => {})"],
    ["opens a date picker", "document.getElementById('day').showPicker()"],
    ["copies a link", "navigator.clipboard.writeText('x').catch(() => {})"],
    ["copies the old way", "document.execCommand('copy')"],
    ["goes full screen", "document.documentElement.requestFullscreen().catch(() => {})"],
    ["shakes a box", "document.getElementById('list').animate([{ opacity: 0 }, { opacity: 1 }], 100)"],
    ["opens a popover", "document.getElementById('pop').showPopover()"],
    ["asks where the person is", "navigator.geolocation.getCurrentPosition(() => {}, () => {})"],
    ["asks to send notifications", "Notification.requestPermission()"],
    ["records a voice", "navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => {})"],
    ["signs in with a passkey", "navigator.credentials.get({ publicKey: { challenge: new Uint8Array(16) } }).catch(() => {})"],
    ["plays faster", "document.querySelector('audio').playbackRate = 2"],
    ["writes an email", "location.href = 'mailto:help@example.com'"],
  ])("says nothing about a button that %s", async (_, js) => {
    expect(await press(`${list}<input id="day" type="date"><div id="pop" popover>More</div><audio></audio><button onclick="${js}">Go</button>`, "Go")).toBeUndefined();
  }, 30_000);

  it("says nothing about a menu that opens by style alone, or a scroll inside a component", async () => {
    expect(await press(`<style>ul { display: none } div:focus-within ul { display: block }</style><div><button>Menu</button><ul><li>Profile</li></ul></div>`, "Menu")).toBeUndefined();
    const inside = `<x-list></x-list><script>
      const root = document.querySelector('x-list').attachShadow({ mode: 'open' });
      root.innerHTML = '${list}';
    </script><button onclick="document.querySelector('x-list').shadowRoot.getElementById('list').scrollTop = 300">Down</button>`;
    expect(await press(inside, "Down")).toBeUndefined();
  }, 30_000);

  it("says nothing on a page with a canvas or a frame in sight, where it can't see what changed", async () => {
    expect(await press(`<canvas width="50" height="50"></canvas><button>Draw</button>`, "Draw")).toBeUndefined();
    expect(await press(`<iframe srcdoc="Player"></iframe><button>Next</button>`, "Next")).toBeUndefined();
    expect(await press(`<canvas hidden></canvas><iframe style="display:none"></iframe><iframe width="1" height="1"></iframe>${list}<button>Dead</button>`, "Dead")).toBe(true);
  }, 30_000);

  it("says nothing about a choice that is already on", async () => {
    expect(await press(`<button aria-pressed="true">All</button><button aria-pressed="false">Open</button>`, "All")).toBeUndefined();
    expect(await press(`<button aria-pressed="true">All</button><button aria-pressed="false">Open</button>`, "Open")).toBe(true);
  }, 30_000);

  it("still notices a dead button that is off the screen, or beside a chat launcher", async () => {
    expect(await press(`<div style="height:1800px">Long page</div><button>Dead</button>`, "Dead")).toBe(true);
    expect(await press(`<div style="height:200px;overflow:auto"><div style="height:600px">Long list</div><button>Dead</button></div>`, "Dead")).toBe(true);
    const frame = (style: string) => `<div style="${style}"><iframe srcdoc="Chat" style="width:48px;height:48px"></iframe></div>`;
    expect(await press(`<button>Dead</button>${frame("position:fixed;right:20px;bottom:20px")}`, "Dead")).toBe(true);
    // A card field in the page, or in the box the button is in.
    expect(await press(`<button>Clear</button>${frame("")}`, "Clear")).toBeUndefined();
    expect(await press(`<div style="position:fixed;top:0">${frame("")}<button>Clear</button></div>`, "Clear")).toBeUndefined();
  }, 30_000);

  it("leaves the page's own functions as they were", async () => {
    await press(`<button>Dead</button>`, "Dead");
    expect(await page.evaluate("[window.print, HTMLMediaElement.prototype.play, Element.prototype.animate].every((f) => String(f).includes('[native code]'))")).toBe(true);
  }, 30_000);
});
