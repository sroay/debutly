import { seesPages, stepsFor } from "../agent/tester";
import type { ModelPrice } from "../llm/meter";
import { peopleOf } from "../persona/people";
import type { CustomerUnit } from "../types";

export interface CostEstimate {
  low: number;
  high: number;
}

// Typical navigation step on the 2026-09-27/28 runs: ~2,500 prompt tokens (page + history, with
// provider-side caching) and ~150 reply tokens. That brackets the observed ~$0.08 per 3-agent run.
// Replace with averages from stored runs once enough are recorded.
const TOKENS_PER_STEP = { input: 2500, output: 150 };

// A tester's step, worked out from what is sent rather than measured: about 1,000 tokens more of
// instructions than a customer, 750 more of page text, 300 of what it hasn't tried yet, and some
// 1,500 more of history, which grows for up to 100 steps. It also writes down the problems it finds.
const TESTER_TOKENS = { input: 6000, output: 200 };
// A picture of the page, up to 1280 x 1600, at 750 pixels a token.
const PICTURE_TOKENS = 2700;

/** Cost range for a run: agents using 60% (low) to 100% (high) of their step budget. */
export function estimateRunCost(o: { agents: number; maxSteps: number; price: ModelPrice | null; tokensPerStep?: { input: number; output: number } }): CostEstimate | null {
  if (!o.price) return null;
  const t = o.tokensPerStep ?? TOKENS_PER_STEP;
  const perStep = (t.input * o.price.inputPerMTok + t.output * o.price.outputPerMTok) / 1_000_000;
  const high = o.agents * o.maxSteps * perStep;
  return { low: high * 0.6, high };
}

/** One agent to price. */
export interface PricedAgent {
  steps: number;
  tokensPerStep: { input: number; output: number };
}

export const customerAgent = (steps: number): PricedAgent => ({ steps, tokensPerStep: TOKENS_PER_STEP });

/** Everyone a model plays, with the steps the run gives each. The page check uses no model. */
export function agentsOf(units: CustomerUnit[], maxSteps: number, testerSteps?: number): PricedAgent[] {
  return peopleOf(units).map((p) => {
    const steps = stepsFor(p, maxSteps, testerSteps);
    if (!p.tester || p.tester === "sweep") return customerAgent(steps);
    return { steps, tokensPerStep: { ...TESTER_TOKENS, input: TESTER_TOKENS.input + (seesPages(p.tester) ? PICTURE_TOKENS : 0) } };
  });
}

/** Cost range for a run of these agents. */
export function estimateAgentsCost(agents: PricedAgent[], price: ModelPrice): CostEstimate {
  const each = agents.map((a) => estimateRunCost({ agents: 1, maxSteps: a.steps, price, tokensPerStep: a.tokensPerStep })!);
  return { low: each.reduce((sum, e) => sum + e.low, 0), high: each.reduce((sum, e) => sum + e.high, 0) };
}

// One evaluator call: the pages (~3,000 tokens; two variants ~5,000) plus rubric and persona in,
// a JSON verdict (~450 tokens) out. Persona generation and the summary add little.
const EVALUATOR_TOKENS = { single: { input: 3500, output: 450 }, experiment: { input: 5500, output: 500 } };

/** Cost range for a perception run: ±20% around the per-call estimate. */
export function estimatePerceptionCost(o: { evaluators: number; experiment: boolean; price: ModelPrice | null }): CostEstimate | null {
  if (!o.price) return null;
  const t = o.experiment ? EVALUATOR_TOKENS.experiment : EVALUATOR_TOKENS.single;
  const mid = (o.evaluators * (t.input * o.price.inputPerMTok + t.output * o.price.outputPerMTok)) / 1_000_000;
  return { low: mid * 0.8, high: mid * 1.2 };
}
