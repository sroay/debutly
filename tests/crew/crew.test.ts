import { chromium } from "playwright";
import { describe, expect, it } from "vitest";
import { runSession } from "../../src/agent/loop";
import { buildSystemPrompt } from "../../src/agent/prompt";
import { stepsFor, testersFor, testerUnits } from "../../src/agent/tester";
import { configArgs } from "../../src/config";
import { crewFor } from "../../src/crew/crew";
import { hostSettings } from "../../src/host/host-run";
import { OpenAiCompatibleLlm } from "../../src/llm/openai-compatible";
import type { LlmClient, LlmRequest } from "../../src/llm/types";
import { generateUnits } from "../../src/persona/generate";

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
    expect([stepsFor(works, 30), stepsFor(design, 30), stepsFor(works, 30, 12)]).toEqual([90, 45, 12]);
  });
  it("reads lists from debutly.json, and lets the command line replace them", () => {
    expect(configArgs({ testers: ["design", "security"] })).toEqual(["--testers", "design", "--testers", "security"]);
    expect(configArgs({ testers: ["design"], customers: 4 }, ["--testers", "2"])).toEqual(["--customers", "4"]);
    expect(hostSettings({}, { url: "http://localhost:1", goal: "g", customers: JOBS, testers: 1 }, ".")).toMatchObject({ as: "both", units: 5, profiles: JOBS, testers: { length: 1 } });
  });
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
