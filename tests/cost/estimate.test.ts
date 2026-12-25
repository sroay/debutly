import { expect, it } from "vitest";
import { stepsFor, testersFor, testerUnits } from "../../src/agent/tester";
import { agentsOf, estimateAgentsCost, estimateRunCost } from "../../src/cost/estimate";
import { asIndividuals } from "../../src/run";
import { persona } from "../helpers/scripted-agents";

it("brackets a run between agents using 60% and 100% of their steps", () => {
  const e = estimateRunCost({ agents: 3, maxSteps: 25, price: { inputPerMTok: 0.75, outputPerMTok: 3.75 } })!;
  // per step: 2,500 input × $0.75/M + 150 output × $3.75/M = $0.0024375
  expect(e.high).toBeCloseTo(3 * 25 * 0.0024375);
  expect(e.low).toBeCloseTo(e.high * 0.6);
});

it("returns no figure for an unknown price", () => {
  expect(estimateRunCost({ agents: 3, maxSteps: 25, price: null })).toBeNull();
});

it("estimates a perception run from evaluator calls", async () => {
  const { estimatePerceptionCost } = await import("../../src/cost/estimate");
  const e = estimatePerceptionCost({ evaluators: 50, experiment: false, price: { inputPerMTok: 0.75, outputPerMTok: 3.75 } })!;
  // per call: 3,500 × 0.75/M + 450 × 3.75/M = $0.0043125
  expect((e.low + e.high) / 2).toBeCloseTo(50 * 0.0043125);
});

it("prices each agent by its own steps, and leaves out the page check", () => {
  const units = [...asIndividuals([persona("p1", "Ava")]), ...testerUnits(testersFor(2))];
  expect(agentsOf(units, 40).map((a) => a.steps)).toEqual([40, 90, 45]);
  expect(agentsOf(units, 12, 12).map((a) => a.steps)).toEqual([12, 12, 12]);
  // The same limits as the run itself keeps to.
  for (const u of units) if (u.kind === "individual" && u.person.tester !== "sweep") expect(agentsOf([u], 40)[0].steps).toBe(stepsFor(u.person, 40));
});

it("prices a tester's step above a customer's, and one with pictures higher still", () => {
  const price = { inputPerMTok: 1, outputPerMTok: 5 };
  const step = (units: Parameters<typeof agentsOf>[0]) => estimateAgentsCost(agentsOf(units, 1, 1), price).high;
  const [works, design] = testerUnits(testersFor(2));
  const [ownWords] = testerUnits(testersFor(["security"]));
  const customer = step(asIndividuals([persona("p1", "Ava")]));
  expect(customer).toBeCloseTo(estimateRunCost({ agents: 1, maxSteps: 1, price })!.high);
  expect(step([works])).toBeGreaterThan(2 * customer);
  // A picture of up to 1280 x 1600 goes with every step.
  expect(step([design]) - step([works])).toBeCloseTo(0.0027);
  expect(step([ownWords])).toBeCloseTo(step([design]));
});
