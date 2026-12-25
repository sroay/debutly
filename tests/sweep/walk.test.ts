/** Which pages the page check opens, as whom, and what it makes of being refused. */
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testerUnits } from "../../src/agent/tester";
import { detectFindings } from "../../src/detect/findings";
import { runSweep } from "../../src/sweep/sweep";
import type { InteractiveElement, Session, Step } from "../../src/types";
import { startSmallApp, type Reply } from "./small-app";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(() => browser.close());
const unit = testerUnits([]).at(-1)!;
const checker = unit.kind === "individual" ? unit.person : undefined!;
type App = Awaited<ReturnType<typeof startSmallApp>>;

const at = (app: App, path: string, text = "", more: Partial<Step> = {}, elements: InteractiveElement[] = []): Step => ({ index: 0, observation: { url: app.url + path, title: "", elements, text }, action: { type: "wait" }, reasoning: "", signals: [], ...more });
const session = (agentId: string, ...steps: Step[]): Session => ({ agentId, personaName: agentId, goal: "", outcome: "success", outcomeNote: "", steps });
const link = (to: string, text: string) => `<a href="${to}">${text}</a> `;
const toLogin: Reply = { status: 303, headers: { location: "/login" } };
const pathOf = (s: Step) => new URL(s.observation.url).pathname;

describe("on a job board with more public pages than it opens", () => {
  let app: App;
  let check: Session;
  let titles: string[];
  const slugs = Array.from({ length: 30 }, (_, i) => `/jobs/job-${"abcdefghijklmnopqrstuvwxyzäöüß"[i].codePointAt(0)!.toString(36)}-berlin`);
  const job = (n: number) => `<h1>Senior Python developer ${n}</h1><p>Berlin</p><p>Full time</p><p>Apply by Friday</p>`;
  beforeAll(async () => {
    app = await startSmallApp((path, member) => {
      if (path === "/") return { body: `<h1>Jobs</h1>${slugs.map((s) => link(s, "Cook")).join("")}${[1, 2, 3].map((n) => link(`/jobs/${n}`, `Python ${n}`)).join("")}${link("/my-jobs", "My jobs")}${link("/admin", "Admin")}${link("/busy", "Busy")}${link("/help/guide", "Guide")}` };
      if (path === "/login") return { body: "<h1>Log in</h1>" };
      if (/^\/jobs\/\d$/.test(path)) return { body: job(Number(path.at(-1))) };
      if (path.startsWith("/jobs/")) return { body: "<h1>Cook</h1><p>Berlin</p>" };
      if (path === "/help/guide") return { body: "<h1>Guide</h1>" };
      if (path === "/busy") return { status: 429, body: "<h1>Slow down</h1>" };
      if (path === "/admin") return { status: 403, body: "<h1>Not allowed</h1>" };
      if (path === "/my-jobs") return member ? { body: "<h1>My jobs</h1>" } : { status: 401, body: `<h1>Log in to see your jobs</h1>` };
      if (path === "/app/home") return member ? { body: `<h1>Home</h1>${link("/app/saved", "Saved")}${link("/app/profile", "Profile")}${link("/account/logoff", "Log off")}${link("/app/gone", "Old page")}<a href="/items/5/x" aria-label="Delete"><svg width="9" height="9"></svg></a>` } : toLogin;
      if (path === "/app/saved") return { body: `<h1>Nothing here yet</h1><p>Jobs you save come here.</p>${link("/app/alerts", "Alerts")}` };
      if (path === "/app/profile" || path === "/app/alerts") return { body: "<h1>Yours</h1>" };
      return undefined;
    });
    const search: InteractiveElement = { id: 1, role: "input:search", name: "Search", tag: "input" };
    const text = (n: number) => `Senior Python developer ${n}\nBerlin\nFull time\nApply by Friday`;
    check = await runSweep({
      browser, origin: app.url, persona: checker, state: app.state, stateOf: "a",
      sessions: [
        session("a", at(app, "/app/home", "Home"), at(app, "/", "Jobs", { action: { type: "fill", id: 1, text: "Python" } }, [search]), at(app, "/jobs/3", text(3)), at(app, "/app/classes/7", "Page not found")),
        session("b", at(app, "/app/classes/63", "Dana's class")),
      ],
    });
    titles = detectFindings([check]).map((f) => f.title);
  }, 240_000);
  afterAll(() => app.close());

  it("keeps room for the signed-in pages, and says how many of each it opened", () => {
    const signedIn = check.steps.filter((s) => s.reasoning === "Page check, signed in.").map(pathOf);
    expect(signedIn).toEqual(expect.arrayContaining(["/", "/app/home", "/app/saved", "/app/profile", "/my-jobs"]));
    expect(check.steps.length).toBeLessThanOrEqual(40);
    expect(check.outcomeNote).toMatch(new RegExp(`^${check.steps.length} pages opened, signed out and signed in \\(20 and ${check.steps.length - 20}\\); \\d+ more were linked but not opened\\.$`));
  });
  it("doesn't let one folder's pages keep the others out", () => {
    expect(check.steps.slice(0, 20).map(pathOf)).toContain("/help/guide");
  });
  it("doesn't report a public page of a kind it had enough of as open without signing in", () => {
    expect(titles.filter((t) => /without signing in/.test(t))).toEqual([]);
  });
  it("reports a link that refuses people only when it refuses who is signed in too", () => {
    expect(titles).toContain(`The link "Admin" on / leads to an error (HTTP 403)`);
    expect(titles.filter((t) => /my.jobs|busy|HTTP 4(01|29)/i.test(t))).toEqual([]);
  });
  it("takes an empty list for a page, and follows its links", () => {
    expect(titles.filter((t) => t.includes("Saved"))).toEqual([]);
    expect(check.steps.map(pathOf)).toContain("/app/alerts");
  });
  it("never opens what signs out or deletes", () => {
    expect(app.seen.map((r) => r.path).filter((p) => /logoff|items/.test(p))).toEqual([]);
  });
  it("opens only its own agent's addresses signed in, and marks those no link led to", () => {
    expect(app.seen.filter((r) => r.member).map((r) => r.path)).not.toContain("/app/classes/63");
    const step = (path: string) => check.steps.find((s) => pathOf(s) === path && s.reasoning === "Page check, signed in.")!;
    expect(step("/app/classes/7").guessedUrl).toBe(true);
    expect(step("/app/home").guessedUrl).toBe(true);
    for (const path of ["/", "/app/saved", "/my-jobs"]) expect(step(path).guessedUrl, path).toBeUndefined();
    expect(titles).toContain(`The link "Old page" on /app/home leads to a page that doesn't exist`);
  });
});

it("reports a dead link an agent followed as a broken link, not as a guess", async () => {
  const app = await startSmallApp((path) => (path === "/" ? { body: "<h1>Home</h1>" } : undefined));
  const dead: InteractiveElement = { id: 1, role: "link", name: "Prices", tag: "a", href: "/prices" };
  const check = await runSweep({ browser, origin: app.url, persona: checker, state: app.state, stateOf: "a", sessions: [session("a", at(app, "/app", "", {}, [dead]), at(app, "/prices"))] });
  expect(detectFindings([check]).map((f) => f.title)).toContain(`The link "Prices" on /app leads to a page that doesn't exist`);
  await app.close();
}, 60_000);

it("leaves single records alone when it isn't known whose session it has", async () => {
  const app = await startSmallApp((path) => (path === "/" || path === "/app" ? { body: "<h1>Home</h1>" } : undefined));
  await runSweep({ browser, origin: app.url, persona: checker, state: app.state, sessions: [session("a", at(app, "/app"), at(app, "/app/classes/63"))] });
  const signedIn = app.seen.filter((r) => r.member).map((r) => r.path);
  expect(signedIn).toContain("/app");
  expect(signedIn).not.toContain("/app/classes/63");
  await app.close();
}, 60_000);

it.each([
  ["the cookie is taken away", true],
  ["the server forgets the session", false],
])("stops looking signed in when it finds itself signed out: %s", async (_, takesCookie) => {
  let ended = false;
  const app = await startSmallApp((path, cookie) => {
    const member = cookie && !ended;
    if (path === "/") return { body: `<h1>Home</h1>${link("/login", "Log in")}` };
    if (path === "/login") return { body: "<h1>Log in</h1>" };
    if (path === "/app") return member ? { body: `<h1>App</h1>${link("/bye", "See you")}${link("/app/one", "One")}${link("/app/two", "Two")}` } : toLogin;
    if (path === "/bye") {
      if (cookie) ended = true; // a sign-out no word gives away
      return { body: "<h1>See you soon</h1>", ...(takesCookie ? { headers: { "set-cookie": "session=; Path=/; Max-Age=0" } } : {}) };
    }
    return path.startsWith("/app/") ? (member ? { body: "<h1>Yours</h1>" } : toLogin) : undefined;
  });
  const check = await runSweep({ browser, origin: app.url, persona: checker, state: app.state, stateOf: "a", sessions: [session("a", at(app, "/app"))] });
  expect(ended).toBe(true);
  const signedIn = check.steps.filter((s) => s.reasoning === "Page check, signed in.").map(pathOf);
  expect(signedIn).toContain("/app");
  expect(signedIn).not.toContain("/login");
  expect(check.outcomeNote).toMatch(/signed the page check out/);
  await app.close();
}, 90_000);

it("doesn't take a React form for one that puts the password in the address", async () => {
  const form = (action: string) => `<form action="${action}"><input type="password" name="p"><button>Go</button></form>`;
  const app = await startSmallApp((path) =>
    path === "/" ? { body: `<h1>Home</h1>${link("/react", "One")}${link("/plain", "Two")}` } : path === "/react" ? { body: form("javascript:throw new Error('A React form was unexpectedly submitted.')") } : path === "/plain" ? { body: form("/in") } : undefined,
  );
  const check = await runSweep({ browser, origin: app.url, persona: checker });
  expect(detectFindings([check]).map((f) => f.title).filter((t) => /put the password/.test(t))).toEqual(["The form on /plain would put the password in the address"]);
  await app.close();
}, 60_000);
