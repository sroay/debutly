import type { LlmClient } from "../llm/types";
import type { Finding, Severity } from "../types";
import { extractJsonObject } from "../util/json";
import { MAYBE_ENVIRONMENT } from "./findings";

const RANK: Record<Severity, number> = { blocker: 0, major: 1, minor: 2 };
const SYSTEM = "You sort the problems that testers and customers noted while using a web app, so that each problem is listed once.";
const REPLY_TOKENS = 8_000;
const MAX_QUOTED = 500;

function question(reported: Finding[]): string {
  const list = reported.map((f, i) => `${i + 1}. [${f.pagePath}, ${f.severity}] ${`${f.title}. ${f.detail}`.replace(/\s+/g, " ").slice(0, MAX_QUOTED)}`);
  return `These problems were noted, each by one agent:

${list.join("\n")}

Which of them are the same fault, noted more than once? Only the same thing going wrong in the same place, or plainly from one cause; two faults on one page are two. When unsure, keep them apart.
Reply with only one JSON object: {"same":[[number,number,…],…]}, listing only groups of two or more, or {"same":[]}.`;
}

function readGroups(raw: string, count: number): number[][] {
  let parsed: unknown;
  try {
    parsed = extractJsonObject(raw);
  } catch {
    return [];
  }
  const same = (parsed as { same?: unknown }).same;
  if (!Array.isArray(same)) return [];
  const taken = new Set<number>();
  return same.flatMap((g) => {
    if (!Array.isArray(g)) return [];
    const members = [...new Set(g)].filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= count && !taken.has(n));
    if (members.length < 2) return [];
    for (const n of members) taken.add(n);
    return [members.map((n) => n - 1)];
  });
}

/** Problems several agents noted become one finding: the worst telling of it, with everyone who met it. */
export async function groupReported(judge: LlmClient, findings: Finding[]): Promise<Finding[]> {
  const reported = findings.filter((f) => f.kind === "reported");
  if (reported.length < 2) return findings;
  const groups = readGroups(await judge.complete({ system: SYSTEM, messages: [{ role: "user", content: question(reported) }], maxTokens: REPLY_TOKENS }), reported.length);
  const merged = new Map<Finding, Finding>();
  const gone = new Set<Finding>();
  for (const group of groups) {
    const [first, ...others] = group.map((i) => reported[i]).sort((a, b) => RANK[a.severity] - RANK[b.severity]);
    // Only the one who quoted the failure has this part.
    const doubt = first.detail.includes(MAYBE_ENVIRONMENT) ? undefined : others.flatMap((f) => f.detail.split("\n\n")).find((part) => part.startsWith(MAYBE_ENVIRONMENT));
    const hitBy = [...new Set([first, ...others].flatMap((f) => f.hitBy))];
    merged.set(first, {
      ...first,
      detail: `${first.detail}\n\nAlso noted as: ${others.map((f) => `"${f.title}"`).join("; ")}.${doubt ? `\n\n${doubt}` : ""}`,
      hitBy,
      visitors: Math.max(hitBy.length, ...[first, ...others].map((f) => f.visitors)),
      evidence: [first, ...others].flatMap((f) => f.evidence),
      // Two people who saw it on their own are worth more than one who saw it twice.
      confidence: hitBy.length > 1 ? "high" : first.confidence,
    });
    for (const f of others) gone.add(f);
  }
  return findings.filter((f) => !gone.has(f)).map((f) => merged.get(f) ?? f);
}

