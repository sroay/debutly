import { expect, it } from "vitest";
import { groupReported } from "../../src/detect/group";
import type { LlmClient } from "../../src/llm/types";
import type { Finding } from "../../src/types";

const noted = (agent: string, title: string, more: Partial<Finding> = {}): Finding => ({ signature: title, kind: "reported", severity: "major", title, detail: `Said by ${agent}.`, pagePath: "/a", hitBy: [agent], visitors: 1, confidence: "medium", evidence: [{ agentId: agent, stepIndex: 0 }], ...more });

it("keeps what one of two agents' notes says of the test environment", async () => {
  const judge: LlmClient = { complete: async () => '{"same":[[1,2]]}' } as unknown as LlmClient;
  const doubt = 'The test environment may be the cause: just before this, it made a request fail with "No API key configured".';
  const [f, ...rest] = await groupReported(judge, [noted("t1", "Generate fails", { severity: "blocker" }), noted("t2", "Generate says No API key", { detail: `${doubt}\n\nSaid by t2.` })]);
  expect(rest).toEqual([]);
  expect(f).toMatchObject({ title: "Generate fails", hitBy: ["t1", "t2"], confidence: "high" });
  expect(f.detail).toBe(`Said by t1.\n\nAlso noted as: "Generate says No API key".\n\n${doubt}`);
});
