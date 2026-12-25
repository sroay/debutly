/**
 * With the agents on queue workers, the page check still gets what they found and a signed-in
 * session. A stand-in for the queue hands each job to a real worker's processor, as Redis would:
 * nothing but JSON crosses.
 */
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Queue, QueueEvents } from "bullmq";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { testerUnits } from "../../src/agent/tester";
import { LocalArtifactStore } from "../../src/artifacts/store";
import { queueDispatch } from "../../src/queue/dispatch";
import type { AgentJob } from "../../src/queue/jobs";
import { createAgentProcessor } from "../../src/queue/processor";
import { asIndividuals, runSimulation, type SimulationResult } from "../../src/run";
import { openDb, type OpenDb } from "../../src/store/db";
import { PgRunStore } from "../../src/store/pg-run-store";
import { startFaultyApp } from "../helpers/faulty-app";
import { persona, scriptedAgents } from "../helpers/scripted-agents";

let app: Awaited<ReturnType<typeof startFaultyApp>>;
let open: OpenDb;
let store: PgRunStore;
let browser: Browser;
let dir: string;
let result: SimulationResult;
const jobs: AgentJob[] = [];

beforeAll(async () => {
  app = await startFaultyApp(0);
  open = await openDb("memory:");
  store = new PgRunStore(open.db);
  browser = await chromium.launch();
  dir = await mkdtemp(join(tmpdir(), "debutly-queue-"));
  const llm = scriptedAgents({ Ava: [{ click: "Log in" }, { fill: ["Name", "Dana Fields"] }, { click: "Go" }, { click: "Dana" }, { done: [true, "Found her"] }] });
  const work = createAgentProcessor({ browser, llm, store, artifactsFor: () => new LocalArtifactStore(dir), inboxFor: () => ({ latest: async () => [] }) });
  const queue = {
    add: async (_: string, data: AgentJob) => {
      jobs.push(data);
      const session = await work({ data: JSON.parse(JSON.stringify(data)) });
      return { waitUntilFinished: async () => JSON.parse(JSON.stringify(session)) };
    },
  } as unknown as Queue;
  result = await runSimulation({
    url: app.url,
    goal: "Find Dana",
    units: [...asIndividuals([persona("p1", "Ava")]), ...testerUnits([])],
    llm,
    maxSteps: 10,
    concurrency: 1,
    outDir: dir,
    store,
    dispatch: ({ runId, runTag, onState }) => queueDispatch(queue, {} as QueueEvents, { runId: runId!, targetUrl: app.url, maxSteps: 10, emailDomain: "agents.test", runTag }, undefined, onState),
  });
}, 120_000);
afterAll(async () => {
  await browser.close();
  await open.close();
  await app.close();
});

it("checks the pages signed out and signed in, here, after the queued agents", () => {
  expect(jobs.map((j) => j.persona.id)).toEqual(["p1"]);
  const check = result.sessions.find((s) => s.agentId === "check")!;
  expect(check.outcomeNote).toMatch(/signed out and signed in/);
  expect(check.steps.map((s) => new URL(s.observation.url).pathname)).toContain("/dashboard");
  expect(result.findings.map((f) => f.title)).toEqual(expect.arrayContaining([expect.stringMatching(/^\/clients\/.* opens without signing in/), "Scripts can read the sign-in cookie"]));
});

it("records it in the store, and keeps the browser's cookies out of the report folder", async () => {
  const run = await store.getRun(result.runId!);
  expect(run!.sessions).toHaveLength(2);
  expect(await readFile(join(dir, "sessions.json"), "utf8")).not.toContain("browserState");
});

it("leaves the run's goal with its people, for running them again", async () => {
  expect(await readFile(join(dir, "people.json"), "utf8")).toContain("Find Dana");
});
