import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runSession } from "../../src/agent/loop";
import { testerUnits } from "../../src/agent/tester";
import { execute } from "../../src/browser/execute";
import { observe } from "../../src/browser/observe";
import { detectFindings } from "../../src/detect/findings";
import { runSweep, shownToStranger, type StrangerFacts } from "../../src/sweep/sweep";
import { saysNotFound, settingChecks } from "../../src/sweep/checks";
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
    session = await runSweep({ browser, origin: app.url, persona: checker, sessions: [member], state, stateOf: "t1" });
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
    expect(titles).toEqual(expect.arrayContaining(["/clients/:id opens without signing in"]));
    expect(titles.filter((t) => t.includes("/dashboard"))).toEqual([]);
  });
  it("reports a broken link once, not as an HTTP error too, and never opens Log out", () => {
    expect(titles.filter((t) => t.includes("/gone"))).toEqual([]);
    expect(titles.filter((t) => /Old offer/.test(t))).toHaveLength(1);
    expect(app.seen).not.toContain("/logout");
  });
});

describe("what shows that a page isn't for strangers", () => {
  const field = (role: string, name: string) => ({ id: 1, tag: "input", role, name });
  const title = field("input:text", "Title");
  const phone = { ...field("input:tel", "Phone"), id: 2 };
  const fill = (path: string, into: typeof title, text: string, seen = "") => ({ ...visit(path, seen), observation: { ...visit(path, seen).observation, elements: [into, phone] }, action: { type: "fill" as const, id: 1, text } });
  const logOut = { id: 9, tag: "a", role: "link", name: "Log out" };
  const page = (text: string, elements: (typeof logOut & { offscreen?: true })[] = []) => ({ url: "", title: "", text, elements });
  const job = page("Senior Python developer, by Dana Fields\nReach me at dana@fields.test");
  const why = (steps: Session["steps"], refused: string[] = ["/app"], shown = job, facts: Partial<StrangerFacts> = {}) =>
    shownToStranger(shown, [{ agentId: "p1", personaName: "A", goal: "", outcome: "success", outcomeNote: "", steps }], { origin: app.url, refused: new Set(refused), publicPages: new Set(["/"]), ...facts });

  it("is what an agent typed once signed in, or its email address", () => {
    expect(why([visit("/app", ""), fill("/app/new", title, "Dana Fields")])).toMatch(/"Dana Fields", which an agent had typed/);
    expect(why([fill("/signup", field("input:email", "Email"), "dana@fields.test")], [])).toMatch(/dana@fields.test/);
    const inside = { ...fill("/new", title, "Dana Fields"), observation: { ...visit("/new", "").observation, elements: [title, phone, logOut] } };
    expect(why([inside], [])).toBeDefined(); // nobody is turned away, but the agent could sign out
  });
  it("is a control to sign out, unless everyone gets one or it is in a closed menu", () => {
    expect(why([], [], page("Rows", [logOut]))).toMatch(/"Log out", as if they had signed in/);
    expect(why([], [], page("Rows", [logOut]), { signOutTells: false })).toBeUndefined();
    expect(why([], [], page("Rows", [{ ...logOut, offscreen: true }]))).toBeUndefined();
  });
  it("is no control to sign out on an empty frame, whose data was refused; what an agent typed still is", () => {
    expect(why([], [], page("Something went wrong", [logOut]), { dataRefused: true })).toBeUndefined();
    expect(why([visit("/app", ""), fill("/app/new", title, "Dana Fields")], ["/app"], job, { dataRefused: true })).toBeDefined();
  });
  it("isn't what was typed on a public page, alone on its page, or into what puts it in the address, as searches do", () => {
    expect(why([visit("/app", ""), fill("/", field("input:text", "Suche"), "Senior Python")])).toBeUndefined();
    const alone = fill("/app/find", field("input:text", "Suche"), "Senior Python");
    expect(why([visit("/app", ""), { ...alone, observation: { ...alone.observation, elements: [title] } }])).toBeUndefined();
    expect(why([visit("/app", ""), fill("/app/jobs", field("input:text", "Was?"), "Senior Python"), visit("/results?q=Senior+Python", "")])).toBeUndefined();
  });
  it("isn't what an agent wrote beside public pages, but a control to sign out there is", () => {
    const steps = [visit("/app", ""), fill("/app/new", title, "Dana Fields")];
    expect(why(steps, ["/app"], job, { typedTells: false })).toBeUndefined();
    expect(why(steps, ["/app"], page("Rows", [logOut]), { typedTells: false })).toBeDefined();
  });
  it("isn't that agents came to it only after signing in", () => {
    expect(why([visit("/app", ""), visit("/jobs/9", "")])).toBeUndefined();
  });
  it("isn't a search, a common word, something typed before signing in or something the app had shown", () => {
    expect(why([visit("/app", ""), fill("/app", field("input:search", "Jobs"), "Senior Python")])).toBeUndefined();
    expect(why([visit("/app", ""), fill("/app", field("input:text", "Job title or keyword"), "Senior Python")])).toBeUndefined();
    expect(why([visit("/app", ""), fill("/new", title, "Python")])).toBeUndefined();
    expect(why([fill("/contact", title, "Dana Fields"), visit("/app", "")])).toBeUndefined();
    expect(why([fill("/contact", title, "Dana Fields")], [])).toBeUndefined();
    expect(why([fill("/login", field("input:email", "Email"), "dana@fields.test", "Try it as dana@fields.test")], [])).toBeUndefined();
  });
});

it("doesn't take an empty list for a page that doesn't exist", () => {
  expect(saysNotFound("Acme", { heading: "Nothing here yet", words: 20 })).toBe(false);
  expect(saysNotFound("Acme", { heading: "Page not found", words: 20 })).toBe(true);
});

it("takes only what signs people in for the sign-in cookie", () => {
  const subjects = (name: string) => settingChecks({ url: "https://a.com/", headers: { "x-frame-options": "DENY", "x-content-type-options": "nosniff" }, cookies: [{ name, httpOnly: false, secure: true }] }).map((c) => c.subject);
  for (const name of ["XSRF-TOKEN", "csrf_token", "next-auth.csrf-token", "__stripe_sid", "_hjSession_123"]) expect(subjects(name), name).toEqual([]);
  for (const name of ["session", "connect.sid", "sb-abc-auth-token", "access_token"]) expect(subjects(name), name).toEqual(["cookie-httponly"]);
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
