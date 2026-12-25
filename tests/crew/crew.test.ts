import { chromium } from "playwright";
import { describe, expect, it } from "vitest";
import { runSession } from "../../src/agent/loop";
import { buildSystemPrompt } from "../../src/agent/prompt";
import { stepsFor, testersFor, testerUnits } from "../../src/agent/tester";
import { configArgs } from "../../src/config";
import { buyersOf, crewFor, crewOf, missingSettings } from "../../src/crew/crew";
import { hostSettings } from "../../src/host/host-run";
import { OpenAiCompatibleLlm } from "../../src/llm/openai-compatible";
import type { LlmClient, LlmRequest } from "../../src/llm/types";
import { generateUnits } from "../../src/persona/generate";
import { asIndividuals } from "../../src/run";
import { persona } from "../helpers/scripted-agents";

const people = (units: ReturnType<typeof testerUnits>) => units.flatMap((u) => (u.kind === "individual" ? [u.person] : []));
const JOBS = ["looking for a job in finance", "a Java developer", "a Python developer", "a shop assistant", "a nurse"];

describe("who a run sends", () => {
  it("sends five customers and two testers for both, and lets each number be chosen", () => {
    expect(crewFor({ as: "both", goal: "g", icp: "i" })).toMatchObject({ customers: 5, testers: [{ areas: ["pages", "forms", "accounts", "data"] }, { areas: ["design"] }] });
    expect(crewFor({ as: "both", customers: 2, testers: ["3"], goal: "g", icp: "i" })).toMatchObject({ customers: 2, testers: { length: 3 } });
    expect(crewFor({ goal: "g", icp: "i" })).toEqual({ as: "customer", profiles: [], customers: undefined, testers: [] });
  });
  it("takes a description of each customer and tester", () => {
    expect(hostSettings({ url: "http://localhost:1", customers: JOBS }, {}, ".")).toMatchObject({ goal: "", profiles: JOBS }); // each description says what they want
    const crew = crewFor({ customers: JOBS, testers: ["tech", "UI/UX", "security"], goal: "Find a job" });
    expect(crew).toMatchObject({ as: "both", customers: 5, profiles: JOBS });
    expect(crew.testers).toEqual([{ areas: ["pages", "forms", "accounts", "data"] }, { areas: ["design"] }, { areas: [], view: "security" }]);
    expect(people(testerUnits(crew.testers)).map((p) => p.name)).toEqual(["Function tester", "Design tester", "Tester for security", "Page check"]);
  });
  it("covers every area whatever the number", () => {
    for (const n of [1, 2, 3, 4, 5]) expect(testersFor(n).flatMap((t) => t.areas).sort()).toEqual(["accounts", "data", "design", "forms", "pages"]);
  });
  it("refuses what it can't do, in words", () => {
    expect(() => crewFor({ testers: 9 })).toThrow(/list what each one should look at/);
    expect(() => crewFor({ customers: "0" })).toThrow(/customers should be a whole number/);
    expect(() => crewFor({ as: "robot" })).toThrow(/as should be/);
    expect(() => hostSettings({ url: "http://localhost:1", goal: "g", customers: [...JOBS, ...JOBS, "one more"] }, {}, ".")).toThrow(/11 customers are described/);
  });
  it("gives a tester with more ground more steps, unless told how many", () => {
    const [works, design] = people(testerUnits(testersFor(2)));
    expect([stepsFor(works, 40), stepsFor(design, 40), stepsFor(works, 40, 12)]).toEqual([90, 45, 12]);
  });
  it("reads lists from debutly.json, and lets the command line replace them", () => {
    expect(configArgs({ testers: ["design", "security"] })).toEqual(["--testers", "design", "--testers", "security"]);
    expect(configArgs({ testers: ["design"], customers: 4 }, ["--testers", "2"])).toEqual(["--customers", "4"]);
    expect(hostSettings({}, { url: "http://localhost:1", goal: "g", customers: JOBS, testers: 1 }, ".")).toMatchObject({ as: "both", units: 5, profiles: JOBS, testers: { length: 1 } });
  });
});

describe("what was asked for against what debutly.json says", () => {
  const url = "http://localhost:1";
  const tester = { url, as: "tester", goal: "g" };
  const customer = { url, as: "customer", goal: "g", icp: "i" };
  it("sends the people asked for, beside those the file is set up for", () => {
    expect(hostSettings({ customers: JOBS }, tester, ".")).toMatchObject({ as: "both", profiles: JOBS, testers: { length: 2 } });
    expect(hostSettings({ testers: 3 }, customer, ".")).toMatchObject({ as: "both", units: 5, testers: { length: 3 } });
    expect(hostSettings({ testers: 3 }, tester, ".")).toMatchObject({ as: "tester", testers: { length: 3 } });
    expect(hostSettings({ customers: 2 }, customer, ".")).toMatchObject({ as: "customer", units: 2, testers: [] });
  });
  it("leaves out the file's people when asked for the other kind only", () => {
    expect(hostSettings({ as: "tester" }, { ...customer, customers: JOBS }, ".")).toMatchObject({ as: "tester", profiles: [], testers: { length: 2 } });
    expect(hostSettings({ as: "customer" }, { ...tester, testers: 4, icp: "i" }, ".")).toMatchObject({ as: "customer", testers: [] });
  });
  it("does the same with flags", () => {
    expect(configArgs({ as: "tester", testers: 1 }, ["--customers", "a nurse"])).toEqual(["--as", "both", "--testers", "1"]);
    expect(configArgs({ as: "customer", customers: 3 }, ["--testers=2"])).toEqual(["--as", "both", "--customers", "3"]);
    expect(configArgs({ customers: 5, testers: 2 }, ["--as", "tester"])).toEqual(["--testers", "2"]);
    expect(configArgs({ customers: 5, testers: 2 }, ["--as=customer"])).toEqual(["--customers", "5"]);
  });
  it("takes agents and customers for one setting", () => {
    expect(configArgs({ customers: 10 }, ["--agents", "2"])).toEqual([]);
    expect(configArgs({ agents: 10 }, ["--customers", "2"])).toEqual([]);
  });
  it("refuses people that contradict it, instead of dropping them", () => {
    expect(() => crewFor({ as: "tester", customers: 5 })).toThrow('as is "tester", which sends no customers, but customers is set too. Use "both", or leave customers out.');
    expect(() => crewFor({ as: "tester", agents: 5 })).toThrow("but agents is set too");
    expect(() => crewFor({ as: "customer", testers: 2 })).toThrow('as is "customer", which sends no testers');
    expect(() => hostSettings({ as: "tester", customers: JOBS }, { url }, ".")).toThrow(/sends no customers/);
  });
  it("asks for a goal when customers and testers are asked for without one", () => {
    expect(() => hostSettings({ customers: 3, testers: 2 }, { url }, ".")).toThrow(/A run needs goal .*icp/);
  });
  it("tells testers the file's goal, as `npx debutly` does", () => {
    expect(hostSettings({}, tester, ".").goal).toBe("g");
    expect(hostSettings({ goal: "forms first" }, tester, ".").goal).toBe("forms first");
  });
});

describe("an earlier run's people", () => {
  const url = "http://localhost:1";
  const customers = asIndividuals([persona("p1", "Ava")]);
  const testers = testerUnits(testersFor(1));
  it("say themselves which way the run goes", () => {
    expect([customers, testers, [...customers, ...testers]].map((units) => crewOf(units).as)).toEqual(["customer", "tester", "both"]);
  });
  it("need no goal and icp again when the run left its goal with them", () => {
    expect(hostSettings({ url }, {}, ".", { units: testers })).toMatchObject({ as: "tester", goal: "" });
    expect(hostSettings({ url }, { goal: "changed since", icp: "i", as: "tester" }, ".", { units: customers, goal: "Sign up" })).toMatchObject({ as: "customer", goal: "Sign up" });
    expect(hostSettings({ url, goal: "Pay", customers: 2 }, {}, ".", { units: customers, goal: "Sign up" }).goal).toBe("Pay");
    expect(hostSettings({ url }, { goal: "Book" }, ".", { units: customers }).goal).toBe("Book");
    expect(() => hostSettings({ url }, {}, ".", { units: customers })).toThrow(/A run needs goal \([^)]*\): /);
  });
});

it("wants an icp for evaluators, unless the customers are described", () => {
  const testers = crewFor({ as: "tester" });
  const described = crewFor({ customers: JOBS });
  expect(missingSettings(testers, { url: "u" })).toEqual([]);
  expect(missingSettings(testers, { url: "u", evaluators: 50 })).toEqual(["icp"]);
  expect(missingSettings(described, { url: "u", evaluators: 50 })).toEqual([]);
  expect(buyersOf(described)).toBe(JOBS.join("; "));
  expect(buyersOf(described, "Job seekers")).toBe("Job seekers");
});

it("makes one customer for each description, in order, and tells them to stay with it", async () => {
  const asked: LlmRequest[] = [];
  const one = (name: string) => ({ name, background: "b", goal: "g", patience: "low", techSavvy: "low" });
  const replies = [[one("A")], [one("A"), one("B")]];
  const llm: LlmClient = { complete: async (req) => (asked.push(req), JSON.stringify(replies.shift())) };
  const units = await generateUnits(llm, "", { kind: "individual", count: 2, employees: 0, profiles: JOBS.slice(0, 2) });
  expect(asked[0].messages[0].content).toContain("1. looking for a job in finance\n2. a Java developer");
  expect(asked[1].messages.at(-1)!.content).toContain("one for each description"); // one was missing
  const [a, b] = units.flatMap((u) => (u.kind === "individual" ? [u.person] : []));
  expect([a.profile, b.profile]).toEqual(JOBS.slice(0, 2));
  expect(buildSystemPrompt(b, "Find a job")).toContain("Above all, about you: a Java developer.");
});

it("shows a design tester the page, and no one else", async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.route("http://app.test/", (r) => r.fulfill({ contentType: "text/html", body: "<h1>Hi</h1><button>Go</button>" }));
  const pictures: boolean[] = [];
  const llm: LlmClient = { complete: async (req) => (pictures.push(!!req.picture && req.picture.subarray(0, 2).toString("hex") === "ffd8"), JSON.stringify({ reasoning: "", action: { type: "done", success: true, note: "" } })) };
  for (const persona of people(testerUnits(testersFor(2))).slice(0, 2)) await runSession({ page, llm, persona, goal: "", origin: "http://app.test/", maxSteps: 1 });
  expect(pictures).toEqual([false, true]);
  await browser.close();
}, 60_000);

it("goes on with the text alone when the model can't look at pictures", async () => {
  const bodies: string[] = [];
  const fetchFn = (async (_: unknown, init: RequestInit) => {
    bodies.push(String(init.body));
    return String(init.body).includes("image_url") ? new Response("No endpoints found that support image input", { status: 404 }) : new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
  }) as typeof fetch;
  const llm = new OpenAiCompatibleLlm({ baseUrl: "http://m.test", apiKey: "k", model: "m", fetchFn });
  const req = { system: "s", messages: [{ role: "user" as const, content: "c" }], picture: Buffer.from("x") };
  expect([await llm.complete(req), await llm.complete(req)]).toEqual(["ok", "ok"]);
  expect(bodies).toHaveLength(3); // asked with a picture once only
});
