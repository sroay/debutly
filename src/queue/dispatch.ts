import type { Queue, QueueEvents } from "bullmq";
import { stepsFor } from "../agent/tester";
import type { RunAgent } from "../crew/run-unit";
import type { BrowserState } from "../persona/inclusion";
import type { Persona } from "../types";
import type { AgentJob, AgentResult } from "./jobs";

/**
 * A RunAgent that queues the session for a worker and waits for its result. Crew order is
 * unchanged: runUnit still waits for the owner before queuing the employees. With `onState`, the
 * worker also sends back the browser's state, which stays out of the session.
 */
export function queueDispatch(queue: Queue, events: QueueEvents, base: Omit<AgentJob, "persona" | "goal" | "brief" | "keepState">, testerSteps?: number, onState?: (persona: Persona, state: BrowserState) => void): RunAgent {
  return async (persona, goal, brief) => {
    const job = await queue.add("agent-session", { ...base, maxSteps: stepsFor(persona, base.maxSteps, testerSteps), persona, goal, brief, ...(onState ? { keepState: true } : {}) } satisfies AgentJob, {
      removeOnComplete: 1000,
      removeOnFail: 1000,
    });
    const { browserState, ...session } = (await job.waitUntilFinished(events)) as AgentResult;
    if (browserState) onState?.(persona, browserState);
    return session;
  };
}
