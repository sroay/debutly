import type { Job } from "bullmq";
import type { Browser } from "playwright";
import { runAgentSession } from "../agent/run-agent";
import type { ArtifactStore } from "../artifacts/store";
import type { Inbox } from "../inbox/types";
import type { LlmClient } from "../llm/types";
import { agentEmail } from "../run";
import type { RunStore } from "../store/run-store";
import type { AgentJob, AgentResult } from "./jobs";

export interface ProcessorDeps {
  browser: Browser;
  llm: LlmClient;
  store: RunStore;
  artifactsFor: (runId: string) => ArtifactStore;
  inboxFor: (mailpitUrl: string) => Inbox;
}

/** Runs one queued agent session, recording it to the store, and returns the session. */
export function createAgentProcessor(d: ProcessorDeps): (job: Pick<Job<AgentJob>, "data">) => Promise<AgentResult> {
  return async ({ data: j }) => {
    let browserState: AgentResult["browserState"];
    const session = await runAgentSession(
      {
        browser: d.browser,
        llm: d.llm,
        origin: new URL(j.targetUrl).origin,
        maxSteps: j.maxSteps,
        artifacts: d.artifactsFor(j.runId),
        emailOf: (p) => agentEmail(p, j.runTag, j.emailDomain),
        inbox: j.mailpitUrl ? d.inboxFor(j.mailpitUrl) : undefined,
        caps: j.caps,
        price: j.price,
        shouldStop: () => d.store.isCancelled(j.runId),
        store: d.store,
        runId: j.runId,
        onState: j.keepState ? (_, state) => void (browserState = state) : undefined,
      },
      j.persona,
      j.goal,
      j.brief,
    );
    return { ...session, ...(browserState ? { browserState } : {}) };
  };
}
