import { expect, it } from "vitest";
import { groupReported } from "../../src/detect/group";
import type { LlmClient } from "../../src/llm/types";
import type { Finding } from "../../src/types";

const noted = (agent: string, title: string, more: Partial<Finding> = {}): Finding => ({ signature: title, kind: "reported", severity: "major", title, detail: `Said by ${agent}.`, pagePath: "/a", hitBy: [agent], visitors: 1, confidence: "medium", evidence: [{ agentId: agent, stepIndex: 0 }], ...more });

it("keeps the test environment's part in a problem that two agents noted", async () => {
  const judge: LlmClient = { complete: async () => '{"same":[[1,2]]}' } as unknown as LlmClient;
  const cause = ["missing key: No API key"];
  const [f, ...rest] = await groupReported(judge, [noted("t1", "Generate fails", { severity: "blocker" }), noted("t2", "Generate says No API key", { sandboxCause: cause })]);
  expect(rest).toEqual([]);
  expect(f).toMatchObject({ title: "Generate fails", hitBy: ["t1", "t2"], confidence: "high", sandboxCause: cause });
});
