import { Redis } from "ioredis";
import type { ModelPrice } from "../llm/meter";
import type { BrowserState } from "../persona/inclusion";
import type { Persona, Session } from "../types";

export const AGENT_QUEUE = "debutly-agent-sessions";

/**
 * One agent session to run on a worker. No secrets: workers take the LLM key, database and
 * artifact credentials from their own environment.
 */
export interface AgentJob {
  runId: string;
  targetUrl: string;
  persona: Persona;
  goal: string;
  brief?: string;
  maxSteps: number;
  caps?: { maxTokens?: number; maxMs?: number };
  price?: ModelPrice | null;
  /** The run's test inbox (Mailpit), for magic links and invites. */
  mailpitUrl?: string;
  emailDomain: string;
  /** Keeps agent email addresses the same whichever worker runs them. */
  runTag: string;
  /** Send the agent's cookies and storage back, for the page check to go in signed in. */
  keepState?: boolean;
}

/** What a worker sends back. The browser's state holds sign-in cookies, for the test copy only. */
export type AgentResult = Session & { browserState?: BrowserState };

/** A Redis client for BullMQ (it needs one it can block on: no request retry limit). */
export const redisClient = (url: string) => new Redis(url, { maxRetriesPerRequest: null });
