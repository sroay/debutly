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
  const t = tester("t1", [step(0, "/reports", { signals: [http(500, "/api/reports", "/reports")] }), step(1, "/reports", { noEffect: true })]);
  const found = detectFindings([...six, t]);
  expect(found.find((f) => f.kind === "http_error")).toMatchObject({ severity: "major", confidence: "medium", hitBy: ["t1"], visitors: 7 });
  expect(found.find((f) => f.kind === "dead_control")).toMatchObject({ severity: "major", confidence: "high" });
  const [slowPage] = detectFindings([...six, sweep([step(0, "/reports", { action: goto("/reports"), signals: [slow("/reports", 9_000)] })])]);
  expect(slowPage).toMatchObject({ kind: "slow_load", confidence: "medium", visitors: 7 });
  // One customer of seven is still doubtful.
  const lone = session("p9", [step(0, "/reports", { signals: [http(500, "/api/reports", "/reports")] })]);
  expect(detectFindings([...six, lone])[0].confidence).toBe("low");
});

it("puts a noted problem down to the test environment when it quotes a failure the environment caused", () => {
  const noKey = http(500, "/api/generate", "/content", { body: JSON.stringify({ error: "No Gemini API key configured" }) });
  const run = (what: string, sandbox: boolean) =>
    detectFindings([tester("t1", [step(0, "/content", { signals: [noKey] }), step(1, "/content", noted(what, { severity: "blocker" }))])], { sandbox }).find((f) => f.kind === "reported")!;
  expect(run("Generate fails with: No Gemini API key configured", true).sandboxCause).toEqual(["missing key: No Gemini API key configured"]);
  expect(run("Generate fails with: No Gemini API key configured", false).sandboxCause).toBeUndefined();
  // Something else noted at that moment stays the app's, with a word of doubt.
  const other = run("Nothing happens after Generate", true);
  expect(other.sandboxCause).toBeUndefined();
  expect(other.detail).toContain("the test environment explains that failure (missing key: No Gemini API key configured)");
  expect(run("Nothing happens after Generate", false).detail).not.toContain("test environment");
});

it("puts a sign-in provider that the test environment has no keys for down to it, when a tester notes it", () => {
  // The 400 itself is left out for a tester, so only the note is there to say it.
  const s = tester("t1", [step(0, "/login", { signals: [http(400, "/auth/v1/authorize", "/login")] }), step(1, "/login", noted('Google sign-in shows "Unsupported provider: provider is not enabled"'))]);
  expect(detectFindings([s], { sandbox: true })[0].sandboxCause).toEqual(["missing key: Unsupported provider"]);
  expect(detectFindings([s])[0].sandboxCause).toBeUndefined();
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
