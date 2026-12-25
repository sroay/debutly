import { expect, it } from "vitest";
import { detectFindings } from "../../src/detect/findings";
import type { Action, Problem, Session, Signal, Step } from "../../src/types";

const B = "http://app.test";
const step = (index: number, path: string, more: Partial<Step> = {}): Step => ({
  index,
  observation: { url: B + path, title: "", text: "", elements: [{ id: 1, role: "button", name: "Go", tag: "button" }] },
  action: { type: "click", id: 1 },
  reasoning: "",
  signals: [],
  ...more,
});
const session = (agentId: string, steps: Step[], more: Partial<Session> = {}): Session => ({ agentId, personaName: agentId, goal: "g", steps, outcome: "success", outcomeNote: "", ...more });
const tester = (agentId: string, steps: Step[], more: Partial<Session> = {}) => session(agentId, steps, { personaName: "Form tester", tester: { areas: ["forms"] }, ...more });
const sweep = (steps: Step[]) => session("check", steps, { personaName: "Page check", tester: "sweep" });
const customers = (n: number, path: string) => Array.from({ length: n }, (_, i) => session(`p${i + 1}`, [step(0, path, { action: { type: "wait" } })]));
const http = (status: number, path: string, page = path, more: Partial<Extract<Signal, { kind: "http_error" }>> = {}): Signal => ({ kind: "http_error", status, requestUrl: B + path, url: B + page, ...more });
const check = (kind: Extract<Signal, { kind: "check" }>["check"], page: string, subject: string, title: string): Signal => ({ kind: "check", check: kind, url: B + page, subject, title, detail: "" });
const slow = (path: string, ms: number, more: Partial<Extract<Signal, { kind: "slow_load" }>> = {}): Signal => ({ kind: "slow_load", url: B + path, ms, finished: true, slowNetwork: false, followed: true, ...more });
const goto = (path: string): Action => ({ type: "goto", path });
const noted = (what: string, more: Partial<Problem> = {}): { problem: Problem } => ({ problem: { what, ...more } });
const reportedIn = (...sessions: Session[]) => detectFindings(sessions).filter((f) => f.kind === "reported");

it("does not call a press dead when a message, a new tab, a dialog or a download answered it", () => {
  const dead = (more: Partial<Step>) => detectFindings([session("a", [step(0, "/signup", { noEffect: true, ...more })])]).filter((f) => f.kind === "dead_control").length;
  expect(dead({})).toBe(1);
  expect(dead({ invalid: ['"Password": Please lengthen this text'] })).toBe(0);
  expect(dead({ newTab: { url: "https://docs.example/", followed: false } })).toBe(0);
  expect(dead({ signals: [{ kind: "dialog", dialogType: "alert", message: "Saved", url: `${B}/signup` }] })).toBe(0);
  expect(dead({ signals: [{ kind: "download", filename: "clients.csv", url: `${B}/signup` }] })).toBe(0);
});

it("points a noted problem at the step that led to the page it was seen on, not at what the agent did next", () => {
  const s = tester("t1", [step(0, "/"), step(1, "/app"), step(2, "/invoices", { action: goto("/settings"), ...noted("Total is 90, should be 100") })]);
  expect(reportedIn(s)[0]).toMatchObject({ pagePath: "/invoices", evidence: [{ agentId: "t1", stepIndex: 1 }] });
  const first = tester("t1", [step(0, "/", noted("The headline has a typo"))]);
  expect(reportedIn(first)[0].evidence).toEqual([{ agentId: "t1", stepIndex: 0 }]);
});

it("leaves out refusals the page check gets at addresses agents made up, and keeps server errors there", () => {
  const visit = (status: number, guessedUrl?: true) => detectFindings([sweep([step(0, "/clients/7", { action: goto("/clients/7"), signals: [http(status, "/clients/7")], ...(guessedUrl ? { guessedUrl } : {}) })])]);
  for (const status of [401, 403, 404]) expect(visit(status, true)).toEqual([]);
  expect(visit(500, true)).toHaveLength(1);
  expect(visit(404)).toHaveLength(1);
});

it("does not doubt what a tester or the page check set off because customers didn't", () => {
  const six = customers(6, "/reports");
  const t = tester("t1", [step(0, "/reports", { action: { type: "wait" }, signals: [http(500, "/api/reports", "/reports")] }), step(1, "/reports", { noEffect: true })]);
  const found = detectFindings([...six, t]);
  expect(found.find((f) => f.kind === "http_error")).toMatchObject({ severity: "major", confidence: "medium", hitBy: ["t1"], visitors: 7 });
  expect(found.find((f) => f.kind === "dead_control")).toMatchObject({ severity: "major", confidence: "high" });
  const [slowPage] = detectFindings([...six, sweep([step(0, "/reports", { action: goto("/reports"), signals: [slow("/reports", 9_000)] })])]);
  expect(slowPage).toMatchObject({ kind: "slow_load", confidence: "medium", visitors: 7 });
  // One customer of seven is still doubtful.
  const lone = session("p9", [step(0, "/reports", { signals: [http(500, "/api/reports", "/reports")] })]);
  expect(detectFindings([...six, lone])[0].confidence).toBe("low");
});

it("says that the test environment may be behind a noted problem only when it quotes the failure just before it, and keeps it in the counts", () => {
  const noKey = http(500, "/api/generate", "/content", { body: JSON.stringify({ error: "No Gemini API key configured." }) });
  const quoted = 'Generate fails with: "No Gemini API key configured"';
  const run = (steps: Step[], sandbox = true) => detectFindings([tester("t1", steps)], { sandbox, blocked: [{ at: 1_000, host: "api.resend.com", url: "https://api.resend.com" }] }).find((f) => f.kind === "reported")!;
  const f = run([step(0, "/content", { signals: [noKey] }), step(1, "/content", noted(quoted, { severity: "blocker" }))]);
  expect(f.sandboxCause).toBeUndefined();
  expect(f.detail).toContain('The test environment may be the cause: just before this, it made a request fail with "No Gemini API key configured."');
  const silent = (steps: Step[], sandbox?: boolean) => {
    const one = run(steps, sandbox);
    expect(one.sandboxCause).toBeUndefined();
    expect(one.detail).not.toContain("test environment");
  };
  // Against a real deployment, the app lacks the key.
  silent([step(0, "/content", { signals: [noKey] }), step(1, "/content", noted(quoted))], false);
  // Something else noted at that moment, on another page, or later on.
  silent([step(0, "/content", { signals: [noKey] }), step(1, "/content", noted("Opening hours show as not configured after saving them twice"))]);
  silent([step(0, "/content", { signals: [noKey] }), step(1, "/calendar", noted(quoted))]);
  silent([step(0, "/content", { signals: [noKey] }), step(1, "/content"), step(2, "/content", noted(quoted))]);
  // Words that any failure has, and words that a failure of the app's own had too.
  const failed = (path: string, error: string, at?: number) => http(500, path, "/content", { body: JSON.stringify({ error }), ...(at ? { startedAt: at, at } : {}) });
  silent([step(0, "/content", { signals: [failed("/api/welcome", "Internal Server Error", 1_000)] }), step(1, "/content", noted("Saving fails with Internal Server Error"))]);
  const both = "Something went wrong, please try again";
  silent([step(0, "/content", { signals: [failed("/api/welcome", both, 1_000), failed("/api/invoices", both, 900_000)] }), step(1, "/content", noted(`Saving says "${both}"`))]);
});

it("takes no noted problem for the test environment's doing on its words alone", () => {
  const s = tester("t1", [step(0, "/book"), step(1, "/book", noted("I cannot book Dr. Lee: the provider is disabled in the list although her calendar is open"))]);
  const site = "The website https://pulsehr.io saved in onboarding is lost: Settings shows an empty Website field";
  const t = tester("t2", [
    step(0, "/onboarding", { action: { type: "fill", id: 1, text: "https://www.pulsehr.io" } }),
    step(1, "/onboarding", { signals: [http(500, "/api/scan", "/onboarding", { body: '{"error":"Could not read pulsehr.io"}' })] }),
    step(2, "/settings", noted(site)),
  ]);
  const found = detectFindings([s, t], { sandbox: true }).filter((f) => f.kind === "reported");
  expect(found).toHaveLength(2);
  for (const f of found) expect([f.sandboxCause, f.detail.includes("test environment")]).toEqual([undefined, false]);
});

it("calls no press dead when the same control did something at another time", () => {
  const press = (index: number, more: Partial<Step> = {}) => step(index, "/profile", { noEffect: true, ...more });
  const saved = (index: number) => ({ ...step(index, "/profile", { action: { type: "wait" } }), observation: { ...step(index, "/profile").observation, text: "Saved" } });
  const dead = (...sessions: Session[]) => detectFindings(sessions).filter((f) => f.kind === "dead_control").length;
  const vain = session("a", [press(0)]);
  expect(dead(vain, session("b", [press(0)]))).toBe(1);
  expect(dead(vain, session("b", [press(0, { noEffect: undefined })]))).toBe(0);
  expect(dead(session("b", [press(0, { noEffect: undefined }), press(1)]))).toBe(0);
  // Another page's button, and a press that failed, say nothing about it.
  expect(dead(vain, session("b", [step(0, "/other")]))).toBe(1);
  expect(dead(vain, session("b", [press(0, { noEffect: undefined, error: "timed out" })]))).toBe(1);
  // Nobody measures what a key press or a double press did, so only a changed page speaks for those.
  const reader = (...steps: Step[]) => session("b", steps, { inclusion: "screen_reader" });
  expect(dead(vain, reader(press(0, { noEffect: undefined }), step(1, "/profile", { action: { type: "wait" } })))).toBe(1);
  expect(dead(vain, reader(press(0, { noEffect: undefined }), saved(1)))).toBe(0);
  expect(dead(vain, session("b", [press(0, { noEffect: undefined, action: { type: "click", id: 1, twice: true } })]))).toBe(1);
});

it("lets a press that only may have done something silence a dead control when no more agents pressed it in vain", () => {
  const press = (agent: string, noEffect?: true) => session(agent, [step(0, "/inbox", noEffect ? { noEffect } : {}), step(1, "/inbox", { action: { type: "wait" } })]);
  const dead = (...sessions: Session[]) => detectFindings(sessions).filter((f) => f.kind === "dead_control");
  // One press fell together with the page's own request for news, and nothing on the page changed.
  expect(dead(press("a", true), press("b"), press("c", true))).toMatchObject([{ severity: "major", hitBy: ["a", "c"] }]);
  expect(dead(press("a", true), press("b"))).toEqual([]);
  // One agent's many presses are one agent's word.
  const again = session("a", [step(0, "/inbox"), step(1, "/inbox", { noEffect: true }), step(2, "/inbox", { noEffect: true })]);
  expect(dead(again)).toEqual([]);
  // The page changed only after the browser had stopped watching: nobody knows why.
  const late = session("d", [step(0, "/inbox", { noEffect: true }), { ...step(1, "/inbox", { action: { type: "wait" } }), observation: { ...step(1, "/inbox").observation, text: "Synced 1 minute ago" } }]);
  expect(dead(press("a", true), late)).toHaveLength(1);
});

it("tells buttons with the same name apart, and lists them once", () => {
  const button = (id: number, name: string) => ({ id, role: "button", name, tag: "button" });
  const press = (agent: string, elements: ReturnType<typeof button>[], id: number, text = "") => {
    const observation = { url: `${B}/pricing`, title: "", text: "", elements };
    return session(agent, [{ ...step(0, "/pricing", { action: { type: "click", id }, ...(text ? {} : { noEffect: true }) }), observation }, { ...step(1, "/pricing", { action: { type: "wait" } }), observation: { ...observation, text } }]);
  };
  const dead = (...sessions: Session[]) => detectFindings(sessions).filter((f) => f.kind === "dead_control");
  const plans = [button(1, "Basic"), button(2, "Choose plan"), button(3, "Pro"), button(4, "Choose plan")];
  const [f, ...rest] = dead(press("a", plans, 2, "Basic chosen"), press("b", plans, 4), press("c", plans, 4));
  expect(rest).toEqual([]);
  expect(f).toMatchObject({ title: 'Pressing button "Choose plan" on /pricing does nothing a person can see', hitBy: ["b", "c"] });
  expect(f.detail).toContain('It is number 2 of 2 with that name, after "Pro".');
  expect(dead(press("a", plans, 4, "Pro chosen"), press("b", plans, 4))).toEqual([]);
  // Two dead ones are one fault.
  expect(dead(press("a", plans, 2), press("b", plans, 4))).toMatchObject([{ hitBy: ["a", "b"] }]);
  const icons = [button(1, ""), button(2, "")];
  expect(dead(press("a", icons, 1, "Menu open"), press("b", icons, 2))).toHaveLength(1);
});

it("knows a sign-in provider without keys by the page that its refusal left behind", () => {
  // As recorded: the browser keeps no body for a 400, and the next page is the bare answer.
  const refusal = { url: `${B}/auth/v1/authorize?provider=google`, title: "", elements: [], text: '{"code":400,"error_code":"validation_failed","msg":"Unsupported provider: provider is not enabled"}' };
  const refused: Signal = { kind: "http_error", status: 400, requestUrl: refusal.url, url: refusal.url };
  const steps = [step(0, "/login", { signals: [refused] }), { ...step(1, "/", noted('Google fails: "Unsupported provider: provider is not enabled"', { severity: "blocker" })), observation: refusal }];
  const [note] = detectFindings([tester("t1", steps)], { sandbox: true });
  expect(note.detail).toContain('just before this, it made a request fail with "Unsupported provider: provider is not enabled"');
  const customer = (sandbox: boolean) => detectFindings([session("p1", steps)], { sandbox }).find((f) => f.kind === "http_error")!;
  expect(customer(true).sandboxCause).toEqual(["missing key: Unsupported provider: provider is not enabled"]);
  expect(customer(false).sandboxCause).toBeUndefined();
});

it("takes a short message for telling when it names the key or the site", () => {
  const lineFor = (error: string) => {
    const failed = http(500, "/api/ai", "/ai", { body: JSON.stringify({ error }), startedAt: 1_000, at: 1_000 });
    const s = tester("t1", [step(0, "/ai", { signals: [failed] }), step(1, "/ai", noted(`Generate fails with "${error}"`))]);
    return detectFindings([s], { sandbox: true, blocked: [{ at: 1_000, host: "api.resend.com", url: "https://api.resend.com" }] }).find((f) => f.kind === "reported")!.detail.includes("test environment");
  };
  expect(["GEMINI_API_KEY is missing", "pulsehr.io unreachable", "Internal Server Error", "Not configured"].map(lineFor)).toEqual([true, true, false, false]);
});

it("names a way out of the test copy, whether a link, a button or a redirect led there", () => {
  const s = tester("t1", [step(0, "/welcome", { signals: [{ kind: "live_link", url: `${B}/welcome`, href: "https://app.example.com/signup" }] })]);
  expect(detectFindings([s])[0].title).toBe("/welcome leads out of the test copy to https://app.example.com");
});

it("takes no later visit as a sign that a page is quick on a slow connection: the browser has its files by then", () => {
  const s = session("p1", [step(0, "/", { signals: [slow("/", 37_000, { slowNetwork: true, followed: undefined })], firstLoad: { url: `${B}/`, ms: 37_000 }, load: { url: `${B}/pricing`, ms: 9_000 } }), step(1, "/pricing", { load: { url: `${B}/`, ms: 450 } })], { inclusion: "slow_connection" });
  const [f] = detectFindings([s]).filter((x) => x.kind === "slow_load");
  expect(f.severity).toBe("major");
  expect(f.detail).not.toContain("Another time");
});

it("compares a slow page only with visits on the same kind of connection", () => {
  const onSlow = session("p1", [step(0, "/", { signals: [slow("/jobs", 40_000, { slowNetwork: true })], load: { url: `${B}/jobs`, ms: 40_000 } })], { inclusion: "slow_connection" });
  const onNormal = session("p2", [step(0, "/", { load: { url: `${B}/jobs`, ms: 400 } })]);
  const [f] = detectFindings([onSlow, onNormal]).filter((x) => x.kind === "slow_load");
  expect(f).toMatchObject({ severity: "major", title: "/jobs took 40 s to load on a slow connection" });
  expect(f.detail).not.toContain("Another time");
});

it("knows a first page that was slow only the first time", () => {
  const s = session("p1", [step(0, "/", { signals: [slow("/", 35_000, { followed: undefined })] }), step(1, "/about", { load: { url: `${B}/`, ms: 300 } })]);
  const [f] = detectFindings([s]).filter((x) => x.kind === "slow_load");
  expect(f.severity).toBe("minor");
  expect(f.detail).toContain("Another time it came in 0.3 s");
});

it("tells the worst of a problem that several agents met", () => {
  const six = session("p1", [step(0, "/", { signals: [slow("/jobs", 6_000)], load: { url: `${B}/jobs`, ms: 6_000 } })]);
  const never = session("p2", [step(0, "/"), step(1, "/", { signals: [slow("/jobs", 30_000, { finished: false })] })]);
  const [f] = detectFindings([six, never]).filter((x) => x.kind === "slow_load");
  expect(f).toMatchObject({ title: "/jobs still hadn't loaded after 30 s", severity: "major", hitBy: ["p1", "p2"] });
  expect(f.evidence).toEqual([{ agentId: "p2", stepIndex: 1 }, { agentId: "p1", stepIndex: 0 }]);
});

it("knows a noted problem again in the next run by its words, not by when it was said", () => {
  const at = (index: number, what: string) => {
    const steps = Array.from({ length: index + 1 }, (_, i) => step(i, "/signup", i === index ? noted(what) : {}));
    return reportedIn(tester("t1", steps))[0].signature;
  };
  expect(at(7, "Sign-up loses the phone number.")).toBe(at(9, "Sign-up  loses the phone number"));
  expect(at(7, "Sign-up loses the phone number")).not.toBe(at(7, "The invoice total is wrong"));
  expect(at(7, "Sign-up loses the phone number")).toMatch(/^reported:\/signup:[0-9a-f]+$/);
});

it("counts two agents who noted the same words as two who saw it", () => {
  const [f, ...rest] = reportedIn(tester("t1", [step(0, "/"), step(1, "/a", noted("Save loses the date"))]), session("p1", [step(0, "/"), step(1, "/a", noted("Save loses the date"))]));
  expect(rest).toEqual([]);
  expect(f).toMatchObject({ hitBy: ["t1", "p1"], confidence: "high" });
});

it("lists what the page check found on two records of a kind once, under :id", () => {
  const on = (i: number, id: number) => step(i, `/clients/${id}`, { action: goto(`/clients/${id}`), signals: [check("missing_alt", `/clients/${id}`, `/clients/${id}`, `An image on /clients/${id} has no description`), check("phone_width", `/clients/${id}`, `/clients/${id}`, `/clients/${id} is too wide for a phone`)] });
  expect(detectFindings([sweep([on(0, 1), on(1, 2)])]).map((f) => [f.signature, f.title])).toEqual([
    ["check:missing_alt:/clients/:id", "An image on /clients/:id has no description"],
    ["check:phone_width:/clients/:id", "/clients/:id is too wide for a phone"],
  ]);
  const link = (text: string) => detectFindings([sweep([step(0, "/", { signals: [check("broken_link", "/", "/help", `The link "${text}" on / leads to a page that doesn't exist`)] })])])[0].title;
  expect(link("Open 24/7")).toBe('The link "Open 24/7" on / leads to a page that doesn\'t exist');
});

it("lists a dead link once, with everyone who followed it", () => {
  const t = tester("t1", [step(0, "/", { signals: [http(404, "/careers")] })]);
  const c = sweep([step(0, "/careers", { action: goto("/careers"), signals: [check("broken_link", "/", "/careers", 'The link "Careers" on / leads to a page that doesn\'t exist')] })]);
  const found = detectFindings([t, c]);
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ kind: "broken_link", hitBy: ["check", "t1"], evidence: [{ agentId: "check", stepIndex: 0 }, { agentId: "t1", stepIndex: 0 }] });
});

it("keeps all of what was said below a title that had to be cut", () => {
  const what = "Added a class with Starts 18:00 and Ends 17:00; it was accepted, showing 'Salsa Basics is on the timetable.' and 'Mon, 28 Dec 2026, 18:00 to 17:00', and the class is on the list of every teacher";
  const [f] = reportedIn(tester("t1", [step(0, "/", noted(what))]));
  expect(f.title.length).toBeLessThanOrEqual(160);
  expect(f.detail).toContain(what);
});
