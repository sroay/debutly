import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runSession } from "../../src/agent/loop";
import { testerUnits } from "../../src/agent/tester";
import { execute } from "../../src/browser/execute";
import { observe } from "../../src/browser/observe";
import { detectFindings } from "../../src/detect/findings";
import { isPrivate, runSweep } from "../../src/sweep/sweep";
import { settingChecks } from "../../src/sweep/checks";
import type { Session } from "../../src/types";
import { startFaultyApp } from "../helpers/faulty-app";
import { persona, scriptedAgents } from "../helpers/scripted-agents";

let app: Awaited<ReturnType<typeof startFaultyApp>>;
let browser: Browser;
beforeAll(async () => {
  app = await startFaultyApp();
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
  await app.close();
});
const unit = testerUnits([]).at(-1)!;
const checker = unit.kind === "individual" ? unit.person : undefined!;

const visit = (path: string, text: string) => ({ index: 0, observation: { url: app.url + path, title: "", elements: [], text }, action: { type: "wait" as const }, reasoning: "", signals: [] });

describe("the page check", () => {
  let session: Session;
  let titles: string[];
  beforeAll(async () => {
    const member: Session = {
      agentId: "t1", personaName: "Page tester", goal: "", outcome: "success", outcomeNote: "", tester: { areas: ["pages"] },
      steps: [visit("/dashboard", "Dashboard\nDana\nOne\nTwo\nThree\nFour"), visit("/clients/1", "Client\nClient: Dana Fields\nPhone: 555 0100\nBalance: 120 EUR\nNotes: prefers mornings")],
    };
    const state = { cookies: [{ name: "faulty_session", value: "ok", domain: "127.0.0.1", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" as const }], origins: [] };
    session = await runSweep({ browser, origin: app.url, persona: checker, sessions: [member], state });
    titles = detectFindings([session]).map((f) => f.title);
  }, 120_000);

  it("finds broken links, images, slow and wide pages", () => {
    expect(titles).toContain(`The link "Old offer" on / leads to a page that doesn't exist`);
    expect(titles).toContain(`The link "Jump" on / goes nowhere`);
    expect(titles).toContain("An image on / doesn't load");
    expect(titles).toContain("An image on / has no description");
    expect(titles).toContain("/slow took 5 s to load");
    expect(titles).toContain("/wide is too wide for a phone");
    expect(titles).toContain("Security headers are missing");
    expect(titles).toContain("Scripts can read the sign-in cookie");
  });
  it("finds a private page that opens for a stranger, and not one that sends them to sign in", () => {
    expect(titles).toContain("/clients/1 opens without signing in");
    expect(titles.filter((t) => t.includes("/dashboard"))).toEqual([]);
  });
  it("reports a broken link once, not as an HTTP error too, and never opens Log out", () => {
    expect(titles.filter((t) => t.includes("/gone"))).toEqual([]);
    expect(titles.filter((t) => /Old offer/.test(t))).toHaveLength(1);
    expect(app.seen).not.toContain("/logout");
  });
});

it("takes a page for private only with reason to", () => {
  const visited = (...steps: ReturnType<typeof visit>[]): Session[] => [{ agentId: "p1", personaName: "A", goal: "", outcome: "success", outcomeNote: "", steps }];
  const before = visited(visit("/signup", ""), visit("/check-email", ""), visit("/app", ""), visit("/app/list", ""));
  const refused = new Set(["/app"]);
  expect(isPrivate("/check-email", "Check your inbox", refused, before, app.url)).toBe(false);
  expect(isPrivate("/app/list", "Rows", refused, before, app.url)).toBe(true);
  const typed = visited({ ...visit("/new", ""), action: { type: "fill", id: 1, text: "Dana Fields" } } as never, visit("/clients/1", ""));
  expect(isPrivate("/clients/1", "Client Dana Fields", new Set(), typed, app.url)).toBe(true); // nothing is guarded, but it shows a stranger what was typed
});

it("says which settings are wrong, and nothing when they are right", () => {
  const right = { url: "https://staging.a.com/", headers: { "content-security-policy": "frame-ancestors 'self'", "x-content-type-options": "nosniff" }, cookies: [{ name: "session", httpOnly: true, secure: true }, { name: "theme", httpOnly: false, secure: false }], missingPage: { status: 404, body: "Not found" } };
  expect(settingChecks(right)).toEqual([]);
  const wrong = settingChecks({ ...right, cookies: [{ name: "session", httpOnly: true, secure: false }], missingPage: { status: 200, body: "Error: x\n    at handler (/srv/app/server.js:10:3)" } });
  expect(wrong.map((c) => c.subject)).toEqual(["cookie-secure", "stack-trace", "soft-404"]);
});

describe("what a person sees of a page", () => {
  it("marks a closed menu's links as off the screen, and says when they come onto it", async () => {
    const page = await browser.newPage();
    await page.goto(`${app.url}/menu`);
    const obs = await observe(page);
    const off = obs.elements.filter((e) => e.offscreen).map((e) => e.name);
    expect(off).toEqual(["Analyse"]); // not what scrolling reaches
    await page.close();

    const llm = scriptedAgents({ Mo: [{ click: "Menu" }, { done: [true, "ok"] }] });
    const p2 = await browser.newPage();
    await p2.goto(app.url);
    await runSession({ page: p2, llm, persona: persona("p1", "Mo"), goal: "x", origin: `${app.url}/menu`, maxSteps: 3 });
    expect(llm.calls[0].messages[0].content).toContain('link "Analyse" (off the screen');
    expect(llm.calls[1].messages[0].content).toContain('now on the screen link "Analyse"');
    await p2.close();
  }, 60_000);

  it("knows a button that does nothing from one that does something", async () => {
    const page = await browser.newPage();
    await page.goto(`${app.url}/about`);
    const obs = await observe(page);
    const id = (name: string) => obs.elements.find((e) => e.name === name)!.id;
    expect((await execute(page, { type: "click", id: id("Subscribe") }, obs, app.url, undefined, { requests: () => 0 })).noEffect).toBe(true);
    expect((await execute(page, { type: "click", id: id("Thank") }, obs, app.url, undefined, { requests: () => 0 })).noEffect).toBeUndefined();
    await page.close();
  }, 30_000);
});

describe("waiting for what a click asked for", () => {
  it("shows the agent the page it went to, says how long it took, and reports it", async () => {
    const llm = scriptedAgents({ Slo: [{ click: "Report" }, { done: [true, "ok"] }] });
    const page = await browser.newPage();
    const session = await runSession({ page, llm, persona: persona("p1", "Slo"), goal: "x", origin: app.url, maxSteps: 3 });
    expect(session.steps[1].observation.url).toBe(`${app.url}/slow`);
    expect(llm.calls[1].messages[0].content).toContain("now on /slow; it took 5 seconds");
    expect(session.steps[0].load?.ms).toBeGreaterThan(5_000);
    expect(detectFindings([session]).map((f) => f.title)).toContain("/slow took 5 s to load");
    await page.close();
  }, 60_000);

  it("does the same for an answer the page fetches", async () => {
    const llm = scriptedAgents({ Fay: [{ click: "Load" }, { done: [true, "ok"] }] });
    const page = await browser.newPage();
    const session = await runSession({ page, llm, persona: persona("p1", "Fay"), goal: "x", origin: `${app.url}/fetching`, maxSteps: 3 });
    expect(session.steps[1].observation.text).toContain("Loaded");
    expect(session.steps[0].signals).toMatchObject([{ kind: "slow_load", finished: true }]);
    expect(detectFindings([session]).map((f) => f.title)).toContain("/slow took 5 s to answer on /fetching");
    await page.close();
  }, 60_000);
});
