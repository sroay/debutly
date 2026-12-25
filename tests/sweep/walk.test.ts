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
    expect(check.outcomeNote).toMatch(new RegExp(`^${check.steps.length} pages opened, signed out and signed in \\(20 and ${check.steps.length - 20}\\); \\d+ more were linked but not opened; 2 links were left alone signed in, as following them may sign out, download or change something\\.$`));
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

it.each(["/app", "/prices"])("reports a dead link an agent followed as a broken link, not as a guess, %s first", async (first) => {
  const app = await startSmallApp((path) => (path === "/" ? { body: "<h1>Home</h1>" } : path === "/app" ? { body: `<h1>App</h1>${link("/prices", "Prices")}` } : undefined));
  const dead: InteractiveElement = { id: 1, role: "link", name: "Prices", tag: "a", href: "/prices" };
  const steps = (a: App) => (first === "/app" ? [at(a, "/app", "", {}, [dead]), at(a, "/prices")] : [at(a, "/prices"), at(a, "/app", "", {}, [dead])]);
  const check = await runSweep({ browser, origin: app.url, persona: checker, state: app.state, stateOf: "a", sessions: [session("a", ...steps(app))] });
  expect(detectFindings([check]).map((f) => f.title).filter((t) => /Prices/.test(t))).toEqual([`The link "Prices" on /app leads to a page that doesn't exist`]);
  await app.close();
}, 60_000);

it("reports no link to a record the agent deleted itself", async () => {
  const app = await startSmallApp((path, member) => (path === "/" ? { body: "<h1>Home</h1>" } : path === "/clients" && member ? { body: "<h1>Clients</h1><p>No clients yet</p>" } : undefined));
  const dana: InteractiveElement = { id: 1, role: "link", name: "Dana", tag: "a", href: "/clients/7" };
  const check = await runSweep({ browser, origin: app.url, persona: checker, state: app.state, stateOf: "a", sessions: [session("a", at(app, "/clients", "Dana", {}, [dana]), at(app, "/clients/7"), at(app, "/clients"))] });
  expect(app.seen.filter((r) => r.member).map((r) => r.path)).toContain("/clients/7");
  expect(detectFindings([check]).map((f) => f.title).filter((t) => /broken|Dana|exist/.test(t))).toEqual([]);
  await app.close();
}, 60_000);

it("opens every section of a workspace whose id is in the address", async () => {
  const sections = ["dashboard", "schedule", "people", "payroll", "chat", "crm"];
  const app = await startSmallApp((path, member) =>
    path === "/" ? { body: `<h1>Acme</h1>${link("/login", "Log in")}` } : path === "/login" ? { body: "<h1>Log in</h1>" } : !member ? toLogin : path === "/w/12/payroll" ? { status: 500 } : { body: `<h1>Hi</h1>${sections.map((s) => link(`/w/12/${s}`, s)).join("")}${link("/w/12/orders/5/ship", "OK")}` },
  );
  const check = await runSweep({ browser, origin: app.url, persona: checker, state: app.state, stateOf: "a", sessions: [session("a", at(app, "/w/12/dashboard"))] });
  const opened = app.seen.filter((r) => r.member).map((r) => r.path);
  expect(opened).toEqual(expect.arrayContaining(sections.map((s) => `/w/12/${s}`)));
  expect(opened).not.toContain("/w/12/orders/5/ship");
  expect(detectFindings([check]).map((f) => f.title)).toContain(`The link "payroll" on /w/:id/dashboard leads to an error (HTTP 500)`);
  await app.close();
}, 60_000);

describe("signed out, on the pages agents had open", () => {
  const logOut: InteractiveElement = { id: 9, role: "link", name: "Log out", tag: "a", href: "/logout" };
  const lines = "Record\nDana Fields\nBorn 1 May 1980\nAllergic to penicillin";
  const record = lines.split("\n").map((l) => `<p>${l}</p>`).join("");
  const opens = async (answer: Parameters<typeof startSmallApp>[0], path: string, text = lines) => {
    const app = await startSmallApp(answer);
    const check = await runSweep({ browser, origin: app.url, persona: checker, sessions: [session("a", at(app, path, text, {}, [logOut]))] });
    await app.close();
    return detectFindings([check]).map((f) => f.title).filter((t) => /without signing in/.test(t));
  };
  it("finds a record's page, and one below a language, though others there are public", async () => {
    expect(await opens((path) => (path === "/" ? { body: "<h1>Clinic</h1>" } : path === "/patients/12/record" ? { body: record + link("/logout", "Log out") } : undefined), "/patients/12/record")).toEqual(["/patients/:id/record opens without signing in"]);
    expect(await opens((path) => (path === "/" ? { body: `<h1>Clinic</h1>${link("/en/login", "Log in")}${link("/en/pricing", "Pricing")}` } : path === "/en/clients" ? { body: record + link("/logout", "Log out") } : path.startsWith("/en/") ? { body: "<h1>Hi</h1>" } : undefined), "/en/clients")).toEqual(["/en/clients opens without signing in"]);
  }, 60_000);
  it("says nothing about an app's frame whose data is refused", async () => {
    const nav = ["Home", "Clients", "Invoices", "Reports"];
    const shell = `${nav.map((n) => `<p>${n}</p>`).join("")}<button>Log out</button><p id="d"></p><script>fetch("/api/x").then((r) => (d.textContent = r.ok ? "Dana" : "Something went wrong"))</script>`;
    const app = (status: number) => opens((path) => (path === "/" ? { body: "<h1>Acme</h1>" } : path === "/app" ? { body: shell } : path === "/api/x" ? { status, body: "{}" } : undefined), "/app", [...nav, "Log out", "Dana"].join("\n"));
    expect(await app(401)).toEqual([]);
    expect(await app(200)).toEqual(["/app opens without signing in"]);
  }, 60_000);
});

it("opens no agent's addresses signed in when it isn't known whose session it has", async () => {
  const app = await startSmallApp((path) => (path === "/" || path === "/home" ? { body: "<h1>Home</h1>" } : undefined));
  const theirs: InteractiveElement = { id: 1, role: "link", name: "Bob's studio", tag: "a", href: "/w/bobs-studio" };
  const check = await runSweep({ browser, origin: app.url, persona: checker, state: app.state, sessions: [session("b", at(app, "/home", "", {}, [theirs]), at(app, "/w/bobs-studio"))] });
  expect(app.seen.filter((r) => r.member).map((r) => r.path)).not.toContain("/w/bobs-studio");
  expect(detectFindings([check]).map((f) => f.title).filter((t) => /studio/.test(t))).toEqual([]);
  await app.close();
}, 60_000);

it("doesn't report public pages an agent found by searching once signed in, nor a job it posted beside them", async () => {
  const job = (n: string) => `<h1>${n} developer</h1><p>Berlin</p><p>Full time</p><p>Apply by Friday</p>`;
  const app = await startSmallApp((path, member) => {
    if (path === "/") return { body: `<h1>Jobs</h1><form action="/search"><input name="q"><button>Search</button></form>${link("/jobs/java-berlin", "Java")}${link("/login", "Log in")}` };
    if (path === "/login") return { body: "<h1>Log in</h1>" };
    if (path === "/search") return { body: `<h1>Results</h1><p>1 job found</p><p>Sorted by date</p><p>All cities</p>${link("/jobs/rust-munich", "Rust developer")}` };
    if (path.startsWith("/jobs/")) return { body: job(path.slice(6)) };
    return path === "/dashboard" ? (member ? { body: "<h1>Hi</h1>" } : toLogin) : undefined;
  });
  const title: InteractiveElement = { id: 1, role: "input:text", name: "Title", tag: "input" };
  const seen = (n: string) => `${n} developer\nBerlin\nFull time\nApply by Friday`;
  const check = await runSweep({
    browser, origin: app.url, persona: checker, state: app.state, stateOf: "a",
    sessions: [session("a", at(app, "/dashboard", "Hi"), at(app, "/search", "Results\n1 job found\nSorted by date\nAll cities"), at(app, "/jobs/rust-munich", seen("rust-munich")), at(app, "/post", "", { action: { type: "fill", id: 1, text: "go-hamburg developer" } }, [title]), at(app, "/jobs/go-hamburg", seen("go-hamburg")))],
  });
  expect(app.seen.some((r) => r.path === "/search" && !r.member)).toBe(true); // it did look
  expect(detectFindings([check]).map((f) => f.title).filter((t) => /without signing in/.test(t))).toEqual([]);
  await app.close();
}, 60_000);

it("goes on signed in when a page that opened once leads elsewhere the second time", async () => {
  let welcomed = false;
  const toHome: Reply = { status: 303, headers: { location: "/home" } };
  const app = await startSmallApp((path, member) => {
    if (path === "/") return { body: `<h1>Acme</h1>${link("/login", "Log in")}` };
    if (path === "/login") return { body: "<h1>Log in</h1>" };
    if (!member) return toLogin;
    if (path === "/welcome") {
      if (welcomed) return toHome;
      welcomed = true;
      return { body: "<h1>Welcome</h1>" };
    }
    if (path === "/app") return toHome;
    if (path === "/home") return { body: `<h1>Home</h1>${link("/reports", "Reports")}${link("/bad", "Bad")}` };
    return path === "/reports" ? { body: "<h1>Reports</h1>" } : undefined;
  });
  const check = await runSweep({ browser, origin: app.url, persona: checker, state: app.state, stateOf: "a", sessions: [session("a", at(app, "/welcome"), at(app, "/app"), at(app, "/home"))] });
  expect(check.steps.map(pathOf)).toEqual(expect.arrayContaining(["/reports", "/bad"]));
  expect(check.outcomeNote).not.toMatch(/signed the page check out/);
  expect(detectFindings([check]).map((f) => f.title)).toContain(`The link "Bad" on /home leads to a page that doesn't exist`);
  await app.close();
}, 60_000);

it("opens nothing signed in that changes data", async () => {
  const changes = ["/account/close", "/invoices/7/refund", "/cart/clear", "/cart/add/blue-shirt", "/reset-demo"];
  const app = await startSmallApp((path, member) => (path === "/" ? { body: `<h1>Acme</h1>${link("/me", "Me")}` } : path === "/login" ? { body: "<h1>Log in</h1>" } : !member ? toLogin : { body: `<h1>Me</h1>${changes.map((p) => link(p, p.slice(1).replace(/[-/]/g, " "))).join("")}${link("/clients/new", "Add client")}` }));
  await runSweep({ browser, origin: app.url, persona: checker, state: app.state, stateOf: "a" });
  const opened = app.seen.filter((r) => r.member).map((r) => r.path);
  expect(opened).toEqual(expect.arrayContaining(["/me", "/clients/new"]));
  expect(opened.filter((p) => changes.includes(p))).toEqual([]);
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

it("opens every kind of page before a second of one kind, and a slow page twice (2026-12-25)", async () => {
  const items = Array.from({ length: 30 }, (_, i) => `/part-${i % 15}/${i}`);
  const app = await startSmallApp((path) => {
    if (path === "/") return { body: `<h1>Home</h1>${items.map((p) => link(p, "Item")).join("")}${Array.from({ length: 20 }, (_, i) => link(`/page${"abcdefghijklmnopqrst"[i]}`, "Page")).join("")}${link("/reports", "Reports")}` };
    if (path === "/reports") {
      const until = Date.now() + 3_100;
      while (Date.now() < until); // the whole app is busy, as with a heavy query
    }
    return { body: `<h1>${path}</h1>` };
  });
  const check = await runSweep({ browser, origin: app.url, persona: checker });
  await app.close();
  const paths = check.steps.map(pathOf);
  expect(paths).toContain("/reports");
  expect(app.seen.filter((s) => s.path === "/reports")).toHaveLength(2);
  expect(paths.filter((p) => p === "/reports")).toHaveLength(1);
  expect(detectFindings([check]).map((f) => f.title)).toEqual(expect.arrayContaining([expect.stringMatching(/^\/reports takes 3\.\d s to load, every time$/)]));
}, 120_000);
