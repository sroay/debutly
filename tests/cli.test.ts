/**
 * What `debutly run` makes of flags and debutly.json together, up to the point where it would spend
 * something. The child has no network, so nothing here can reach a model.
 */
import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { testersFor, testerUnits } from "../src/agent/tester";
import { asIndividuals } from "../src/run";
import { persona } from "./helpers/scripted-agents";

const url = "http://localhost:3000";
const offline = `--import=data:text/javascript,globalThis.fetch=async()=>{throw(new(Error)("offline"))}`;

/** Runs the command in a folder of its own. --max-cost 0.0001 stops every run that got that far. */
async function run(args: string[], config: object = {}, files: Record<string, unknown> = {}): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "debutly-cli-"));
  for (const [name, content] of Object.entries({ "debutly.json": config, ...files })) await writeFile(join(folder, name), JSON.stringify(content));
  const env = { ...process.env, NODE_OPTIONS: offline, DEBUTLY_API_KEY: "none", DEBUTLY_PROVIDER: "openai-compatible", DEBUTLY_BASE_URL: "http://127.0.0.1:9", DEBUTLY_NAV_MODEL: "anthropic/claude-haiku-4.5" };
  return new Promise((done) => {
    execFile(process.execPath, [resolve(__dirname, "../bin/debutly.mjs"), "--max-cost", "0.0001", ...args], { cwd: folder, env }, (err, stdout, stderr) => done(`${stdout}${stderr}exit ${err?.code ?? 0}`));
  });
}

describe("flags and debutly.json together", () => {
  it("sends the customers asked for, beside the testers of the file", async () => {
    const out = await run(["--customers", "a nurse", "--customers", "a Java developer", "--customers", "a cook"], { url, as: "tester", testers: 1 });
    expect(out).toContain("(4 agents × up to 100 steps");
  }, 60_000);

  it("takes --agents over the file's customers", async () => {
    expect(await run(["--agents", "2"], { url, goal: "g", icp: "i", customers: 10 })).toContain("(2 agents × up to 40 steps");
  }, 60_000);

  it("refuses a run that names people it wouldn't send", async () => {
    expect(await run(["--as", "tester", "--customers", "5"], { url })).toMatch(/as is "tester", which sends no customers[\s\S]*exit 1/);
  }, 60_000);

  it("says what is missing", async () => {
    expect(await run([], { url, goal: "g" })).toMatch(/A run needs icp \(who the customers are[\s\S]*exit 1/);
  }, 60_000);
});

describe("an earlier run's people", () => {
  const testers = testerUnits(testersFor(2));

  it("prices them by the steps they really get, and the page check not at all", async () => {
    const out = await run(["--people", "people.json"], { url }, { "people.json": testers });
    expect(out).toContain("(2 agents × up to 90 steps");
    expect(out).toContain("Refusing to start: this run could cost up to");
  }, 60_000);

  it("wants a goal only for customers whose run left none", async () => {
    const files = { "people.json": asIndividuals([persona("p1", "Ava")]) };
    expect(await run(["--people", "people.json"], { url }, files)).toMatch(/A run needs goal \(/);
    expect(await run(["--people", "people.json"], { url, goal: "Sign up" }, files)).toContain("Refusing to start: this run could cost");
    expect(await run(["--people", "people.json"], { url }, { "people.json": files["people.json"].map((u) => ({ ...u, goal: "Sign up" })) })).toContain("Refusing to start: this run could cost");
  }, 120_000);
});

describe("evaluators", () => {
  it("need to know who the buyers are", async () => {
    expect(await run(["--evaluators", "50"], { url, as: "tester" })).toMatch(/A run needs icp \([\s\S]*exit 1/);
    expect(await run(["--evaluators", "50"], { url, customers: ["a nurse", "a cook"] })).toContain("+ 50 evaluators");
  }, 60_000);
});
