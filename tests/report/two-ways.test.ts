import { expect, it } from "vitest";
import { renderReport } from "../../src/report/markdown";
import type { Finding, InteractiveElement, Session, Signal, Step } from "../../src/types";

const B = "http://a.test";
const link = (id: number, name: string, href: string): InteractiveElement => ({ id, role: "link", name, tag: "a", href });
const step = (index: number, path: string, more: Partial<Step> = {}, elements: InteractiveElement[] = []): Step => ({ index, observation: { url: B + path, title: "", text: "", elements }, action: { type: "wait" }, reasoning: "", signals: [], ...more });
const customer = (steps: Step[], more: Partial<Session> = {}): Session => ({ agentId: "p1", personaName: "Ava", goal: "Buy", outcome: "success", outcomeNote: "ok", steps, ...more });
const tester = (steps: Step[], more: Partial<Session> = {}): Session => ({ agentId: "t1", personaName: "Form tester", goal: "", outcome: "success", outcomeNote: "Checked: sign-up.", steps, tester: { areas: ["forms"] }, ...more });
const sweep = (steps: Step[]): Session => ({ agentId: "check", personaName: "Page check", goal: "", outcome: "success", outcomeNote: "1 page opened.", steps, tester: "sweep" });
const noted = (title: string, more: Partial<Finding> = {}): Finding => ({ signature: title, kind: "reported", severity: "major", title, detail: `Said by the form tester, on /invoices.`, pagePath: "/invoices", hitBy: ["t1"], visitors: 1, confidence: "medium", evidence: [{ agentId: "t1", stepIndex: 0 }], ...more });
const report = (sessions: Session[], findings: Finding[] = []) => renderReport({ targetUrl: B, goal: "", sessions, findings });
const section = (md: string, title: string) => md.split(`## ${title}\n`)[1]?.split("\n## ")[0] ?? "";
const slow = (path: string, ms: number, more: Partial<Extract<Signal, { kind: "slow_load" }>> = {}): Signal => ({ kind: "slow_load", url: B + path, ms, finished: true, slowNetwork: false, followed: true, ...more });

it("says that a tester stopped by an error tested nothing, instead of giving a clean pass", () => {
  const md = report([tester([], { outcome: "error", outcomeNote: "429 rate limit" })]);
  const tested = section(md, "What was tested");
  expect(tested).toContain('Stopped early by an engine error ("429 rate limit"), so its area is untested.');
  expect(tested).not.toContain("In its words");
  expect(tested).not.toContain("Every page that a link led to");
  expect(section(md, "Fix these first")).toContain("**Form tester stopped early**, so forms and saving may be untested.");
  const cancelled = section(report([tester([step(0, "/")], { outcome: "cancelled", outcomeNote: "run cancelled" }), sweep([step(0, "/")])]), "What was tested");
  expect(cancelled).toContain("The run was stopped before it finished, so part of its area is untested.");
  expect(cancelled).not.toContain("Every page that a link led to");
});

it("counts a page a customer opened as opened", () => {
  const home = [link(1, "Pricing", "/pricing"), link(2, "Careers", "/careers")];
  const tested = section(report([customer([step(0, "/", {}, home), step(1, "/pricing")]), tester([step(0, "/", {}, home)]), sweep([step(0, "/")])]), "What was tested");
  expect(tested).toContain("Linked, but opened by nobody: /careers.");
});

it("shows what a tester didn't test on a line of its own", () => {
  const lines = (outcomeNote: string) => section(report([tester([step(0, "/")], { outcomeNote })]), "What was tested").split("\n");
  const listed = lines("Checked: sign-up. Wrong: '1 classes'. Not tested: Help, team invites.");
  expect(listed).toContain("  - **Not tested:** Help, team invites.");
  expect(listed.find((l) => l.startsWith("- **Form tester**"))).toMatch(/In its words: "Checked: sign-up\. Wrong: '1 classes'\."$/);
  expect(lines("Checked sign-up. Could not test class creation or reload.")).toContain("  - **Not tested:** class creation or reload.");
  expect(lines("Checked: sign-up.").join("\n")).not.toContain("Not tested");
  for (const note of ["Checked signup; not tested: billing, team.", "Checked signup. **Not tested:** billing, team.", "- Checked signup\n- Not tested: billing, team."]) expect(lines(note)).toContain("  - **Not tested:** billing, team.");
  // On lines of their own, under a heading or as a list.
  expect(lines("Checked signup and login\nNot tested: billing")).toContain("  - **Not tested:** billing");
  expect(lines("Checked signup and login\nNot tested: billing").find((l) => l.startsWith("- **Form tester**"))).toMatch(/In its words: "Checked signup and login"$/);
  expect(lines("Tested:\n- signup\n\nNot tested:\n- billing\n- team\n\nThe rest works.")).toContain("  - **Not tested:** billing, team");
  expect(lines("## Not tested\n- billing\n- team")).toContain("  - **Not tested:** billing, team");
  expect(lines("Signup works. *Not tested:* billing")).toContain("  - **Not tested:** billing");
  // What follows a "Not tested" that says it all is no part of it.
  expect(lines("- Not tested: billing.\n- Signup works.")).toContain("  - **Not tested:** billing.");
  expect(lines("Checked signup; not tested: billing.").find((l) => l.startsWith("- **Form tester**"))).toMatch(/In its words: "Checked signup"$/);
});

it("says how long a customer waited for a page that never came, and for the first one", () => {
  const waiting = (steps: Step[]) => section(report([customer(steps.map((s) => ({ ...s, action: { type: "back" } })))]), "How it was for each customer").split("\n").find((l) => l.startsWith("- Waiting"));
  const quick = { load: { url: `${B}/pricing`, ms: 400 } };
  expect(waiting([step(0, "/", { signals: [slow("/jobs", 30_000, { finished: false })] }), step(1, "/", quick)])).toBe("- Waiting: Slowest: /jobs, which hadn't arrived after 30 s.");
  expect(waiting([step(0, "/", { firstLoad: { url: `${B}/`, ms: 9_000 } }), step(1, "/", quick)])).toBe("- Waiting: Slowest: /, 9.0 s.");
  expect(waiting([step(0, "/", { firstLoad: { url: `${B}/`, ms: 300 } }), step(1, "/", quick)])).toBe("- Waiting: Every page came quickly.");
  // A first step that stayed on the page has the first page's time itself.
  expect(waiting([step(0, "/", { load: { url: `${B}/`, ms: 20 } })])).toBe("- Waiting: Every page came quickly.");
  // The first page moved itself on to another address.
  expect(waiting([step(0, "/dashboard", { load: { url: `${B}/`, ms: 20 } }), step(1, "/dashboard")])).toBe("- Waiting: Every page came quickly.");
});

it("doesn't count a press that a message or a new tab answered as one that did nothing", () => {
  const press = (index: number, more: Partial<Step> = {}) => step(index, "/", { action: { type: "click", id: 1 }, noEffect: true, ...more }, [link(1, "Go", "/x")]);
  const md = report([customer([press(0), press(1, { invalid: ['"Email": Please fill out this field'] }), press(2, { newTab: { url: "https://docs.example", followed: false } })])]);
  expect(section(md, "How it was for each customer")).toContain("- 1 press did nothing.");
});

it("ends the way to a noted problem where it was noticed, with the picture of that page", () => {
  const t = tester([
    step(0, "/", { action: { type: "goto", path: "/invoices" }, screenshotPath: "screenshots/t1-000.png" }),
    step(1, "/invoices", { action: { type: "goto", path: "/settings" }, screenshotPath: "screenshots/t1-001.png", problem: { what: "Total is 90, should be 100" } }),
  ]);
  const found = section(report([t], [noted("Total is 90, should be 100")]), "Findings");
  expect(found).toContain("1. went to /invoices");
  expect(found).not.toContain("went to /settings");
  expect(found).toContain("Screenshot: screenshots/t1-000.png");
  // Noticed on arrival, no step led to it.
  const first = tester([step(0, "/", { action: { type: "goto", path: "/invoices" }, screenshotPath: "screenshots/t1-000.png", problem: { what: "The headline has a typo" } }), step(1, "/invoices")]);
  const arrival = section(report([first], [noted("The headline has a typo", { pagePath: "/" })]), "Findings");
  expect(arrival).toContain("Noticed on the first page, before the first step.");
  expect(arrival).not.toContain("went to /invoices");
  expect(arrival).not.toContain("Screenshot");
});

it("says what was expected for each noted problem, and the advice for them once", () => {
  const fix = section(report([tester([step(0, "/")])], [
    noted("The total is wrong", { detail: "Expected: 100, the sum of the lines. Seen twice.\n\nSaid by the form tester, on /invoices.", hitBy: ["t1", "t2"] }),
    noted("The date is lost"),
    noted("The income is short", { detail: "Expected: Expected income of £30." }),
    noted("Generate fails", { detail: 'The test environment may be the cause: just before this, it made a request fail with "GEMINI_API_KEY is missing"\n\nSaid by the form tester, on /ai.' }),
  ]), "Fix these first");
  expect(fix).toContain("1. **The total is wrong** (major, noted by 2 agents). Expected: 100, the sum of the lines.");
  expect(fix).toContain("2. **The date is lost** (major, noted by one agent).\n");
  expect(fix).toContain("3. **The income is short** (major, noted by one agent). Expected income of £30.");
  expect(fix).toContain("4. **Generate fails** (major, noted by one agent). The test environment may be the cause: see below.");
  expect(fix.match(/by hand/g)).toHaveLength(1);
});

it("shows what pages and agents wrote as text, not as markup", () => {
  const t = tester([step(0, "/", { action: { type: "fill", id: 1, text: "<b>`x`" }, reasoning: "Try\nmarkup <!--" })]);
  const c = customer([step(0, "/")], { outcome: "gave_up", outcomeNote: "Broken | page\nwith <script>" });
  const md = report([c, t], [noted("The list shows <!-- after saving", { detail: "The list shows <!-- after\nsaving\n\nExpected: `x`" })]);
  expect(md).toContain("### [MAJOR] The list shows \\<!-- after saving");
  expect(md).toContain("The list shows \\<!-- after saving\n\nExpected: \\`x\\`");
  expect(md).toContain('typed "\\<b>\\`x\\`" into element #1 — "Try markup \\<!--"');
  expect(md).toContain("| Ava | — | — | gave_up | Broken \\| page with \\<script> |");
  expect(md).not.toMatch(/(?<!\\)<(!--|script|b>)/);
});

it("doesn't count a page that turned its visitor away as opened (2026-12-25)", () => {
  const home = [link(1, "Reports", "/reports")];
  const refusal: Signal = { kind: "http_error", status: 403, requestUrl: `${B}/reports`, url: `${B}/reports` };
  const viewer = tester([step(0, "/", { signals: [refusal] }, home), step(1, "/reports")]);
  expect(section(report([viewer]), "What was tested")).toContain("Linked, but opened by nobody: /reports.");
  const owner = tester([step(0, "/", {}, home), step(1, "/reports")], { agentId: "t2" });
  expect(section(report([viewer, owner]), "What was tested")).not.toContain("opened by nobody");
});
