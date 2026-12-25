import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { LocalArtifactStore, type ArtifactStore } from "./artifacts/store";
import { goalProgress } from "./agent/progress";
import { runAgentSession } from "./agent/run-agent";
import { isSweep, stepsFor } from "./agent/tester";
import { runUnit, type RunAgent } from "./crew/run-unit";
import { detectFindings } from "./detect/findings";
import { groupReported } from "./detect/group";
import type { Inbox } from "./inbox/types";
import type { LlmClient } from "./llm/types";
import type { BrowserState } from "./persona/inclusion";
import { PEOPLE_FILE, peopleFile } from "./persona/people";
import { renderReport } from "./report/markdown";
import type { ModelPrice } from "./llm/meter";
import { blockedCalls, type SandboxOutbox } from "./sandbox/outbox";
import type { NewRun, RunStore, RunUsage, SideEffect } from "./store/run-store";
import type { CustomerUnit, Finding, Persona, Session, Tester } from "./types";
import { mapWithConcurrency } from "./util/pool";

export interface SimulationOptions {
  url: string;
  goal: string;
  /** Individuals and/or business crews; crews run owner first, then invited employees. */
  units: CustomerUnit[];
  llm: LlmClient;
  /** A model of its own for each agent, instead of `llm` (e.g. a coding assistant playing one customer at a time). */
  llmFor?: (persona: Persona) => LlmClient;
  /** Tells how far each agent that gave up or ran out of steps got with its goal; without one, reports leave that out. */
  judge?: LlmClient;
  maxSteps: number;
  /** Steps each tester may take; by the ground it has to cover when left out. */
  testerSteps?: number;
  /** How many units run at once. */
  concurrency: number;
  outDir: string;
  /** Gives each agent its own email address and lets it read mail (magic links, invites). */
  inbox?: Inbox;
  emailDomain?: string;
  /** The app's sandbox outbox, to tell failures the test environment caused from real ones. */
  sandboxOutbox?: SandboxOutbox;
  /** Where screenshots go; defaults to <outDir>/screenshots. */
  artifacts?: ArtifactStore;
  /** Records the run as it happens (and provides its kill switch). */
  store?: RunStore;
  /** An existing run to record into (e.g. one queued by an API); otherwise one is created. */
  runId?: string;
  /** What to record about the run when creating it. */
  run?: Omit<NewRun, "targetUrl" | "goal">;
  /** Per-agent limits. */
  caps?: { maxTokens?: number; maxMs?: number };
  /** The nav model's price, to cost each session. */
  price?: ModelPrice | null;
  /** In-memory kill switch when there is no store (e.g. Ctrl+C). */
  shouldStop?: () => boolean | Promise<boolean>;
  /** Where to keep each agent's browser state (cookies, storage) at the end, for `debutly hear`. */
  browserStateDir?: string;
  /** Called as each agent that ran here finishes, or turns out never to have been invited. */
  onAgentDone?: (session: Session) => void;
  /**
   * Sends each agent somewhere else to run (e.g. a queue of workers) instead of this process. The
   * page check stays here: it needs what all of them did and, through `onState`, a signed-in browser.
   */
  dispatch?: (ctx: { runId?: string; runTag: string; onState?: (persona: Persona, state: BrowserState) => void }) => RunAgent;
}

export const asIndividuals = (personas: Persona[]): CustomerUnit[] => personas.map((p) => ({ kind: "individual", id: p.id, person: p }));

export function agentEmail(persona: Pick<Persona, "id" | "name">, runTag: string, domain: string): string {
  const slug = persona.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || "agent"}.${persona.id}.${runTag}@${domain}`;
}

export interface SimulationResult {
  runId?: string;
  sessions: Session[];
  findings: Finding[];
  reportPath: string;
  usage: RunUsage;
}

/** Sums sessions' usage; the cost is known only if every session's is. */
export function runUsage(sessions: Session[]): RunUsage {
  const costs = sessions.filter((s) => s.usage).map((s) => s.usage!.costUsd);
  return {
    inputTokens: sessions.reduce((n, s) => n + (s.usage?.inputTokens ?? 0), 0),
    outputTokens: sessions.reduce((n, s) => n + (s.usage?.outputTokens ?? 0), 0),
    costUsd: costs.length && costs.every((c) => c !== undefined) ? costs.reduce((a, c) => a + (c ?? 0), 0) : undefined,
  };
}

/**
 * The state of an agent that ended up signed in, and its id, going by how much its browser holds. Not the
 * account tester's when there is another: it signs out, and changes passwords.
 */
function signedInState(states: { persona: Persona; state: BrowserState }[]): { state?: BrowserState; stateOf?: string } {
  const held = ({ state }: { state: BrowserState }) => state.cookies.length + state.origins.reduce((n, o) => n + o.localStorage.length, 0);
  const rank = (x: { persona: Persona; state: BrowserState }) => held(x) - ((x.persona.tester as Tester | undefined)?.areas?.includes("accounts") ? 1_000 : 0);
  const best = states.filter((x) => held(x) > 0).sort((a, b) => rank(b) - rank(a))[0];
  return best ? { state: best.state, stateOf: best.persona.id } : {};
}

export async function runSimulation(o: SimulationOptions): Promise<SimulationResult> {
  await mkdir(o.outDir, { recursive: true });
  const artifacts = o.artifacts ?? new LocalArtifactStore(join(o.outDir, "screenshots"));
  const origin = new URL(o.url).origin;
  const started = new Date();
  const runTag = started.getTime().toString(36);
  const emailOf = (p: Persona) => agentEmail(p, runTag, o.emailDomain ?? "agents.test");
  const { store } = o;
  const runId = store ? (o.runId ?? (await store.createRun({ targetUrl: o.url, goal: o.goal, ...o.run }))) : o.runId;
  if (store && runId) await store.recordUnits(runId, o.units);
  // The run kill switch: the store's (so another process can cancel) or the caller's.
  const shouldStop = store && runId ? () => store.isCancelled(runId) : o.shouldStop;
  // Queue mode: workers run the agents (and record them), and only the page check runs here.
  const pageCheck = o.units.some(isSweep);
  const browser = o.dispatch && !pageCheck ? undefined : await chromium.launch();
  const states: { persona: Persona; state: BrowserState }[] = [];
  const onState = (persona: Persona, state: BrowserState) => void states.push({ persona, state });
  const finished: Session[] = [];
  try {
    const runHere: RunAgent = async (persona, goal, brief) => {
      if (await shouldStop?.()) return { agentId: persona.id, personaName: persona.name, goal, steps: [], outcome: "cancelled", outcomeNote: "run cancelled before this agent began" };
      const session = await runAgentSession(
        { browser: browser!, llm: o.llmFor?.(persona) ?? o.llm, origin, maxSteps: stepsFor(persona, o.maxSteps, o.testerSteps), artifacts, emailOf, inbox: o.inbox, caps: o.caps, price: o.price, shouldStop, store, runId, browserStateDir: o.browserStateDir, onState, sweep: { sessions: finished, ...signedInState(states) } },
        persona,
        goal,
        brief,
      );
      o.onAgentDone?.(session);
      return session;
    };
    const sendOut = o.dispatch?.({ runId, runTag, onState: pageCheck ? onState : undefined });
    const runAgent: RunAgent = (persona, goal, brief) => (sendOut && persona.tester !== "sweep" ? sendOut : runHere)(persona, goal, brief);
    // The page check goes last: it opens the pages the others found, with a session one of them left.
    const runOne = async (unit: CustomerUnit) => {
      const done = await runUnit(unit, o.goal, { runAgent, emailOf, inbox: o.inbox });
      for (const s of done) if (s.outcome === "not_invited") o.onAgentDone?.(s);
      finished.push(...done);
      return done;
    };
    const perUnit = await mapWithConcurrency(o.units.filter((u) => !isSweep(u)), o.concurrency, runOne);
    for (const unit of o.units.filter(isSweep)) perUnit.push(await runOne(unit));
    const sessions = perUnit.flat();
    if (o.judge) {
      const judge = o.judge;
      await mapWithConcurrency(sessions.filter((s) => !s.tester), o.concurrency, async (s) => {
        try {
          const parts = await goalProgress(judge, s);
          if (parts) s.progress = parts;
        } catch (err) {
          console.warn(`Could not tell how far ${s.personaName} got: ${err instanceof Error ? err.message : err}`);
        }
      });
    }
    // Teammates who were never invited never ran; record them too.
    if (store && runId) for (const s of sessions.filter((x) => x.outcome === "not_invited")) await store.finishSession(runId, s);

    let sideEffects: SideEffect[] = [];
    if (o.sandboxOutbox) {
      try {
        sideEffects = await o.sandboxOutbox.entriesSince(started);
      } catch (err) {
        console.warn(`Could not read the sandbox outbox, so failures are not checked against it: ${err instanceof Error ? err.message : err}`);
      }
    }
    let findings = detectFindings(sessions, { blocked: blockedCalls(sideEffects), sandbox: !!o.sandboxOutbox });
    if (o.judge && !(await shouldStop?.())) {
      try {
        findings = await groupReported(o.judge, findings);
      } catch (err) {
        console.warn(`Problems noted more than once are listed more than once: ${err instanceof Error ? err.message : err}`);
      }
    }
    const usage = runUsage(sessions);
    const reportMd = renderReport({ targetUrl: o.url, goal: o.goal, sessions, findings, units: o.units, usage, model: o.run?.model });
    const reportPath = join(o.outDir, "report.md");
    await writeFile(join(o.outDir, "sessions.json"), JSON.stringify(sessions, null, 2));
    await writeFile(join(o.outDir, "findings.json"), JSON.stringify(findings, null, 2));
    await writeFile(join(o.outDir, PEOPLE_FILE), peopleFile(o.units, o.goal));
    await writeFile(reportPath, reportMd);
    if (store && runId) {
      const status = sessions.some((s) => s.outcome === "cancelled") ? "cancelled" : "finished";
      await store.finishRun(runId, { status, findings, reportMd, usage, sideEffects });
    }
    return { runId, sessions, findings, reportPath, usage };
  } catch (err) {
    if (store && runId) {
      await store
        .finishRun(runId, { status: "failed", findings: [], reportMd: `Run failed: ${err instanceof Error ? err.message : err}`, usage: { inputTokens: 0, outputTokens: 0 }, sideEffects: [] })
        .catch(() => {});
    }
    throw err;
  } finally {
    await browser?.close();
  }
}
