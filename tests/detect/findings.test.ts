import { expect, it } from "vitest";
import { detectFindings } from "../../src/detect/findings";
import { blockedCalls } from "../../src/sandbox/outbox";
import type { Action, Session, Signal, Step } from "../../src/types";

const B = "http://app.test";
const step = (index: number, path: string, signals: Signal[] = [], action: Action = { type: "click", id: 1 }, names: string[] = ["Go"]): Step => ({
  index,
  observation: { url: B + path, title: "", text: "", elements: names.map((name, id) => ({ id, role: "button", name, tag: "button" })) },
  action,
  reasoning: "",
  signals,
});
const session = (agentId: string, steps: Step[]): Session => ({ agentId, personaName: agentId, goal: "g", steps, outcome: "gave_up", outcomeNote: "" });

it("finds HTTP errors, escalates critical paths and scores consensus", () => {
  const invite500: Signal = { kind: "http_error", status: 500, requestUrl: `${B}/api/invite`, url: `${B}/dashboard` };
  const findings = detectFindings([session("a", [step(0, "/dashboard", [invite500])]), session("b", [step(0, "/dashboard", [invite500])])]);
  const f = findings.find((x) => x.kind === "http_error")!;
  expect(f.severity).toBe("blocker");
  expect(f.hitBy).toEqual(["a", "b"]);
  expect(f.visitors).toBe(2);
  expect(f.confidence).toBe("high");
  expect(f.evidence).toEqual([
    { agentId: "a", stepIndex: 0 },
    { agentId: "b", stepIndex: 0 },
  ]);
});

it("finds an error an app hid in a 200 OK reply, with no result, as major, and a blocker on a sign-up path (2026-11-04)", () => {
  const hidden: Signal = { kind: "api_error", message: "User does not have access to this workspace", requestUrl: `${B}/graphql`, url: `${B}/dashboard` };
  const [f] = detectFindings([session("a", [step(0, "/dashboard", [hidden])]), session("b", [step(0, "/dashboard", [hidden])])]).filter((x) => x.kind === "api_error");
  expect(f).toMatchObject({ severity: "major", hitBy: ["a", "b"], title: "An answer of 200 OK from /graphql carried an error" });
  expect(f.detail).toContain('"User does not have access to this workspace"');
  const [onSignUp] = detectFindings([session("a", [step(0, "/signup", [{ ...hidden, url: `${B}/signup` }])])]).filter((x) => x.kind === "api_error");
  expect(onSignUp.severity).toBe("blocker");
});

it("counts pages that differ only by an id as one page", () => {
  const limits = (account: number): Signal => ({ kind: "http_error", status: 404, requestUrl: `${B}/api/v1/accounts/${account}/limits`, url: `${B}/app/accounts/${account}/onboarding` });
  const unnamed = (i: number, path: string, signals: Signal[] = []) => step(i, path, signals, { type: "wait" }, [""]);
  const findings = detectFindings([
    session("a", [unnamed(0, "/app/accounts/2/onboarding", [limits(2)])]),
    session("b", [unnamed(0, "/app/accounts/3/onboarding", [limits(3)])]),
    session("c", [unnamed(0, "/app/records/9b2c0e4a-51f6-4c3e-8d7b-2f1e0c9a7b31/edit")]),
  ]);
  expect(findings.map((f) => [f.title, f.hitBy.join(","), f.visitors]).sort()).toEqual([
    ["HTTP 404 from /api/v1/accounts/:id/limits", "a,b", 2],
    ["Unlabeled button on /app/accounts/:id/onboarding", "a,b", 2],
    ["Unlabeled button on /app/records/:id/edit", "c", 1],
  ]);
});

it("ignores favicon misses and browser echoes of HTTP errors", () => {
  const findings = detectFindings([
    session("a", [
      step(0, "/", [
        { kind: "http_error", status: 404, requestUrl: `${B}/favicon.ico`, url: `${B}/` },
        { kind: "console_error", message: "Failed to load resource: the server responded with a status of 500", url: `${B}/` },
      ]),
    ]),
  ]);
  expect(findings.filter((f) => f.kind !== "a11y_unlabeled")).toEqual([]);
});

it("flags unlabeled buttons once per page", () => {
  const findings = detectFindings([
    session("a", [step(0, "/dashboard", [], undefined, ["Save", ""]), step(1, "/dashboard", [], undefined, ["Save", ""])]),
  ]);
  const a11y = findings.filter((f) => f.kind === "a11y_unlabeled");
  expect(a11y).toHaveLength(1);
  expect(a11y[0].pagePath).toBe("/dashboard");
  expect(a11y[0].severity).toBe("minor");
});

it("detects stuck agents and rates a lone stuck agent low confidence", () => {
  const same: Action = { type: "click", id: 0 };
  const stuck = session("a", [step(0, "/settings", [], same), step(1, "/settings", [], same), step(2, "/settings", [], same)]);
  const others = ["b", "c", "d", "e"].map((id) => session(id, [step(0, "/settings")]));
  const f = detectFindings([stuck, ...others]).find((x) => x.kind === "stuck")!;
  expect(f.severity).toBe("major");
  expect(f.visitors).toBe(5);
  expect(f.confidence).toBe("low");
});

it("sorts by severity then confidence", () => {
  const findings = detectFindings([
    session("a", [
      step(0, "/docs", [{ kind: "http_error", status: 404, requestUrl: `${B}/docs`, url: `${B}/docs` }]),
      step(1, "/pricing", [{ kind: "page_error", message: "x is not defined", url: `${B}/pricing` }]),
    ]),
  ]);
  expect(findings.map((f) => f.severity)).toEqual(["blocker", "minor"]);
});

it("treats onboarding and sign-in as critical paths", () => {
  const f = detectFindings([
    session("a", [step(0, "/onboarding", [{ kind: "http_error", status: 401, requestUrl: `${B}/api/orgs`, url: `${B}/onboarding` }])]),
  ]).find((x) => x.kind === "http_error")!;
  expect(f.severity).toBe("major");
});

it("attributes a failure to the test environment when it blocked an outbound call during that request", () => {
  const t = 1_000_000;
  const scrape502: Signal = { kind: "http_error", status: 502, requestUrl: `${B}/api/analyze`, url: `${B}/onboarding`, startedAt: t, at: t + 800 };
  const invite500: Signal = { kind: "http_error", status: 500, requestUrl: `${B}/api/invite`, url: `${B}/onboarding`, startedAt: t + 10_000, at: t + 10_300 };
  const findings = detectFindings([session("a", [step(0, "/onboarding", [scrape502, invite500])])], {
    blocked: [{ host: "competitor.com", url: "https://competitor.com/", at: t + 400 }],
  });
  expect(findings.find((f) => f.title.includes("/api/analyze"))?.sandboxCause).toEqual(["competitor.com"]);
  expect(findings.find((f) => f.title.includes("/api/invite"))?.sandboxCause).toBeUndefined();
});

it("does not blame the test environment if the same failure also happened without a blocked call", () => {
  const t = 1_000_000;
  const fail = (start: number): Signal => ({ kind: "http_error", status: 502, requestUrl: `${B}/api/analyze`, url: `${B}/onboarding`, startedAt: start, at: start + 500 });
  const findings = detectFindings([session("a", [step(0, "/onboarding", [fail(t)])]), session("b", [step(0, "/onboarding", [fail(t + 60_000)])])], {
    blocked: [{ host: "competitor.com", url: "https://competitor.com/", at: t + 100 }],
  });
  expect(findings.find((f) => f.kind === "http_error")?.sandboxCause).toBeUndefined();
});

it("does not report an address the agent made up as a broken page, but does a broken emailed link", () => {
  const missing = (path: string): Signal => ({ kind: "http_error", status: 404, requestUrl: `${B}${path}`, url: `${B}${path}` });
  const guessed = { ...step(0, "/dashboard", [missing("/settings")], { type: "goto", path: "/settings" }), guessedUrl: true };
  const emailed = step(1, "/login", [missing("/join")], { type: "goto", path: `${B}/join?token=abc` });
  const findings = detectFindings([session("a", [guessed, emailed])]).filter((f) => f.kind === "http_error");
  expect(findings.map((f) => f.title)).toEqual(["HTTP 404 from /join"]);
});

it("in a test environment, puts a server error that says a key is missing down to the environment, quoting the app", () => {
  const noKey: Signal = { kind: "http_error", status: 503, requestUrl: `${B}/api/composer/adapt`, url: `${B}/content`, body: JSON.stringify({ error: "No API key found for provider: gemini. Configure it in Settings > API Keys.", retryable: true }) };
  const noAi: Signal = { kind: "http_error", status: 500, requestUrl: `${B}/api/smart/analyze-business`, url: `${B}/onboarding`, body: JSON.stringify({ error: "No AI API configured", suggestion: "Configure GOOGLE_AI_API_KEY" }) };
  const realBug: Signal = { kind: "http_error", status: 500, requestUrl: `${B}/api/briefing`, url: `${B}/`, body: JSON.stringify({ error: "Cannot read properties of undefined (reading 'map')" }) };
  const findings = detectFindings([session("a", [step(0, "/content", [noKey, noAi, realBug])])], { blocked: [], sandbox: true });
  expect(findings.find((f) => f.title.includes("/api/composer/adapt"))?.sandboxCause).toEqual([
    "missing key: No API key found for provider: gemini. Configure it in Settings > API Keys.",
  ]);
  expect(findings.find((f) => f.title.includes("/api/smart/analyze-business"))?.sandboxCause).toEqual(["missing key: No AI API configured"]);
  expect(findings.find((f) => f.title.includes("/api/briefing"))?.sandboxCause).toBeUndefined();
});

it("recognises a missing key however the app words it (2026-10-20)", () => {
  const body = (error: string) => JSON.stringify({ error });
  const at = (path: string, error: string): Signal => ({ kind: "http_error", status: 503, requestUrl: `${B}${path}`, url: `${B}/`, body: body(error) });
  const signals = [
    at("/api/a", "No Gemini API key configured. Set GEMINI_API_KEY or add a BYOK key in settings."),
    at("/api/b", "OPENAI_API_KEY is not set"),
    at("/api/c", "Set ANTHROPIC_API_KEY to enable this feature"),
    at("/api/d", "Failed to generate briefing"),
  ];
  const findings = detectFindings([session("a", [step(0, "/", signals)])], { blocked: [], sandbox: true });
  const env = (path: string) => findings.find((f) => f.title.endsWith(path))?.sandboxCause !== undefined;
  expect([env("/api/a"), env("/api/b"), env("/api/c"), env("/api/d")]).toEqual([true, true, true, false]);
});

it("puts a sign-in provider the test environment has no keys for down to the environment (2026-10-25)", () => {
  const google: Signal = {
    kind: "http_error",
    status: 400,
    requestUrl: "http://127.0.0.1:54421/auth/v1/authorize?provider=google",
    url: `${B}/login`,
    body: JSON.stringify({ code: 400, error_code: "validation_failed", msg: "Unsupported provider: provider is not enabled" }),
  };
  const [f] = detectFindings([session("a", [step(0, "/login", [google])])], { blocked: [], sandbox: true }).filter((x) => x.kind === "http_error");
  expect(f.sandboxCause).toEqual(["missing key: Unsupported provider: provider is not enabled"]);
  // Outside a test environment it is the app's to answer for.
  expect(detectFindings([session("a", [step(0, "/login", [google])])]).find((x) => x.kind === "http_error")?.sandboxCause).toBeUndefined();
});

it("judges only the app's own pages for their language, not a sign-in server's raw error page", () => {
  const appPage = { ...step(0, "/login"), observation: { ...step(0, "/login").observation, lang: "en", dir: "ltr", arabicShare: 0 } };
  const authError = { ...step(1, "/auth/v1/authorize"), observation: { ...step(1, "/x").observation, url: "http://127.0.0.1:54421/auth/v1/authorize?provider=google", lang: "", dir: "ltr", arabicShare: 0 } };
  expect(detectFindings([session("a", [appPage, authError])]).filter((f) => f.kind === "language")).toEqual([]);
});

it("in a test environment, puts a failure to read the website the agent made up down to the environment (2026-10-17)", () => {
  // The agent's company and its site are invented: pulsehr.io has no DNS records, so the app's
  // website read fails before the sandbox ever sees a call.
  const unreadable = (site: string): Signal => ({
    kind: "http_error",
    status: 502,
    requestUrl: `${B}/api/smart/analyze-business`,
    url: `${B}/onboarding`,
    body: JSON.stringify({ error: "Could not read that website", details: `unsafe target: DNS lookup failed for ${site}: getaddrinfo ENOTFOUND ${site}` }),
  });
  const typed = (site: string) => step(0, "/onboarding", [], { type: "fill", id: 1, text: site });
  const echoed: Signal = { kind: "http_error", status: 500, requestUrl: `${B}/api/profile`, url: `${B}/onboarding`, body: '{"error":"null value in column \\"plan\\" for pulsehr.io"}' };
  const findings = detectFindings(
    [session("a", [typed("https://www.pulsehr.io/"), step(1, "/onboarding", [unreadable("pulsehr.io"), echoed])]), session("b", [typed("nimbusly.io"), step(1, "/onboarding", [unreadable("nimbusly.io")])])],
    { blocked: [], sandbox: true },
  );
  expect(findings.find((f) => f.title.endsWith("/api/smart/analyze-business"))?.sandboxCause).toEqual(["made-up site: nimbusly.io", "made-up site: pulsehr.io"]);
  // Naming the site is not enough: the app has to say it couldn't reach it.
  expect(findings.find((f) => f.title.endsWith("/api/profile"))?.sandboxCause).toBeUndefined();
  // A site this agent never typed is the app's own problem.
  const other = detectFindings([session("a", [typed("pulsehr.io"), step(1, "/onboarding", [unreadable("stripe.com")])])], { blocked: [], sandbox: true });
  expect(other[0].sandboxCause).toBeUndefined();
  // Against a real deployment the app must cope with a bad address itself.
  const real = detectFindings([session("a", [typed("pulsehr.io"), step(1, "/onboarding", [unreadable("pulsehr.io")])])], { blocked: [] });
  expect(real[0].sandboxCause).toBeUndefined();
});

it("counts AI calls the sandbox answered with a stand-in, but not emails it said were sent", () => {
  const at = new Date(1_000_000);
  const effect = (outcome: string, channel: string, host: string) => ({ outcome, channel, host, url: `https://${host}/`, at, rule: null, recipient: null, summary: null });
  const calls = blockedCalls([effect("faked", "ai", "ai.sandbox.invalid"), effect("faked", "email", "api.resend.com"), effect("blocked", "unknown", "site.example")] as never);
  expect(calls.map((c) => c.host)).toEqual(["ai.sandbox.invalid", "site.example"]);
});

it("against a real deployment, a missing key is the app's bug", () => {
  const noKey: Signal = { kind: "http_error", status: 503, requestUrl: `${B}/api/composer/adapt`, url: `${B}/content`, body: '{"error":"No API key found for provider: gemini"}' };
  const findings = detectFindings([session("a", [step(0, "/content", [noKey])])], { blocked: [] });
  expect(findings.find((f) => f.kind === "http_error")?.sandboxCause).toBeUndefined();
});

it("blames the environment only when every occurrence is explained, by a blocked call or a missing key", () => {
  const t = 1_000_000;
  const blockedOnce: Signal = { kind: "http_error", status: 502, requestUrl: `${B}/api/analyze`, url: `${B}/onboarding`, startedAt: t, at: t + 500 };
  const keyOnce: Signal = { kind: "http_error", status: 502, requestUrl: `${B}/api/analyze`, url: `${B}/onboarding`, body: "Gemini API key is missing" };
  const unexplained: Signal = { kind: "http_error", status: 502, requestUrl: `${B}/api/analyze`, url: `${B}/onboarding`, body: "upstream timed out" };
  const blocked = [{ host: "site.example", url: "https://site.example/", at: t + 100 }];
  const both = detectFindings([session("a", [step(0, "/onboarding", [blockedOnce])]), session("b", [step(0, "/onboarding", [keyOnce])])], { blocked, sandbox: true });
  expect(both[0].sandboxCause).toEqual(["missing key: Gemini API key is missing", "site.example"]);
  const notAll = detectFindings([session("a", [step(0, "/onboarding", [keyOnce])]), session("b", [step(0, "/onboarding", [unexplained])])], { blocked, sandbox: true });
  expect(notAll[0].sandboxCause).toBeUndefined();
});

it("reports a slow page, more seriously when it took over 30 s or never arrived", () => {
  const slow = (ms: number, finished = true, slowNetwork = true): Signal => ({ kind: "slow_load", url: `${B}/`, ms, finished, slowNetwork });
  const [took41] = detectFindings([session("a", [step(0, "/", [slow(41_000)])])]).filter((f) => f.kind === "slow_load");
  expect(took41).toMatchObject({ title: "/ took 41 s to load on a slow connection", severity: "major" });
  expect(took41.detail).toMatch(/^On a slow connection \(500 kbit\/s/);
  const [took12] = detectFindings([session("a", [step(0, "/", [slow(12_000, true, false)])])]).filter((f) => f.kind === "slow_load");
  expect(took12).toMatchObject({ title: "/ took 12 s to load", severity: "minor" });
  const [never] = detectFindings([session("a", [step(0, "/", [slow(90_000, false)])])]).filter((f) => f.kind === "slow_load");
  expect(never).toMatchObject({ title: "/ still hadn't loaded after 90 s on a slow connection", severity: "major" });
});

it("says how much a slow page sent, and when most of it came uncompressed, that the test copy may be to blame", () => {
  const MB = 1024 * 1024;
  const slow = (assets: { files: number; bytes: number; uncompressedBytes: number }): Signal => ({ kind: "slow_load", url: `${B}/`, ms: 90_000, finished: false, slowNetwork: true, assets });
  const [plain] = detectFindings([session("a", [step(0, "/", [slow({ files: 570, bytes: 10.2 * MB, uncompressedBytes: 10.2 * MB })])])]).filter((f) => f.kind === "slow_load");
  expect(plain.detail).toContain("By then it had received 10.2 MB of scripts and styles, and 10.2 MB of that came uncompressed.");
  expect(plain.detail).toContain("If the real site compresses them, it is lighter than this test copy.");
  const [packed] = detectFindings([session("a", [step(0, "/", [slow({ files: 40, bytes: 3 * MB, uncompressedBytes: 0.1 * MB })])])]).filter((f) => f.kind === "slow_load");
  expect(packed.detail).toContain("By then it had received 3.0 MB of scripts and styles, compressed.");
});

it("reports a control that something keeps covering, even when the agent works round it", () => {
  const coveredSave = (index: number): Step => ({
    ...step(index, "/dashboard/profile", [], { type: "click", id: 0 }, ["Save"]),
    error: 'another element covers it: <line x2="8" x1="16" y1="13" y2="13">',
  });
  const tryKeys = (index: number): Step => step(index, "/dashboard/profile", [], { type: "press", key: "Enter" }, ["Save"]);
  const once = detectFindings([session("a", [coveredSave(0), tryKeys(1)])]);
  expect(once.find((f) => f.kind === "covered")).toBeUndefined();
  const [f] = detectFindings([session("a", [coveredSave(0), tryKeys(1), coveredSave(2)])]).filter((x) => x.kind === "covered");
  expect(f).toMatchObject({ title: 'Can\'t click button "Save" on /dashboard/profile: something covers it', severity: "major", hitBy: ["a"] });
  expect(f.detail).toContain('<line x2="8" x1="16" y1="13" y2="13">');
  expect(f.evidence).toEqual([{ agentId: "a", stepIndex: 2 }]);
});

it("reports a covered control two people met once each, under the same thing (Believele, 2026-12-25)", () => {
  // The phone's bottom bar lay over "Generate CV": two customers tried it once each and gave up.
  const bar = '<nav aria-label="Main" class="fixed bottom-3">';
  const coveredCv = (by = bar): Step => ({ ...step(0, "/dashboard/documents", [], { type: "click", id: 0 }, ["Generate CV"]), error: `another element covers it: ${by}` });
  const pressedCv = step(1, "/dashboard/documents", [], { type: "click", id: 0 }, ["Generate CV"]);
  const coveredIn = (...sessions: Session[]) => detectFindings(sessions).filter((f) => f.kind === "covered");
  const [f, ...more] = coveredIn(session("a", [coveredCv()]), session("b", [coveredCv()]));
  expect(more).toEqual([]);
  expect(f).toMatchObject({ title: 'Can\'t click button "Generate CV" on /dashboard/documents: something covers it', hitBy: ["a", "b"] });
  // Different things over it, or one of them got past it: not sure enough.
  expect(coveredIn(session("a", [coveredCv()]), session("b", [coveredCv('<div class="toast">')]))).toEqual([]);
  expect(coveredIn(session("a", [coveredCv()]), session("b", [coveredCv(), pressedCv]))).toEqual([]);
  // Someone on a wide screen who pressed it says nothing about the phone.
  expect(coveredIn(session("a", [coveredCv()]), session("b", [coveredCv()]), session("c", [pressedCv]))).toHaveLength(1);
});

it("drops a covered control the agent pressed fine later on the same page: what lay over it went away (2026-11-04)", () => {
  // A dropdown list over "Add agents": the agent chose from it, then pressed Add agents.
  const coveredAdd = (index: number): Step => ({ ...step(index, "/inboxes/new/agents", [], { type: "click", id: 0 }, ["Add agents"]), error: "another element covers it: <button type=\"button\">" });
  const pressedAdd = step(3, "/inboxes/new/agents", [], { type: "click", id: 0 }, ["Add agents"]);
  const chose = step(2, "/inboxes/new/agents", [], { type: "click", id: 0 }, ["Sarah P2"]);
  expect(detectFindings([session("a", [coveredAdd(0), coveredAdd(1), chose, pressedAdd])]).filter((f) => f.kind === "covered")).toEqual([]);
  // Never pressed afterwards: still a finding.
  expect(detectFindings([session("a", [coveredAdd(0), coveredAdd(1), chose])]).filter((f) => f.kind === "covered")).toHaveLength(1);
});

it("does not call an agent stuck for waiting while the app works", () => {
  const waiting = (i: number) => step(i, "/content", [], { type: "wait" });
  const findings = detectFindings([session("a", [waiting(0), waiting(1), waiting(2)])]);
  expect(findings.find((f) => f.kind === "stuck")).toBeUndefined();
});

it("reports unlabeled form controls by what people call them, not only buttons and links", () => {
  const radios: Step = { ...step(0, "/dashboard/analyze"), observation: { url: `${B}/dashboard/analyze`, title: "", text: "", elements: [{ id: 29, role: "input:radio", name: "", tag: "input" }, { id: 30, role: "select", name: "", tag: "select" }, { id: 31, role: "input:file", name: "", tag: "input" }] } };
  const titles = detectFindings([session("a", [radios])]).filter((f) => f.kind === "a11y_unlabeled").map((f) => f.title).sort();
  expect(titles).toEqual(["Unlabeled dropdown on /dashboard/analyze", "Unlabeled radio button on /dashboard/analyze"]);
});
