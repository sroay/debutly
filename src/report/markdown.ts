import { describeAction } from "../agent/describe";
import { describeProgress } from "../agent/progress";
import { MEASURED } from "../detect/findings";
import { headline } from "../detect/headline";
import { describeCriterion } from "../detect/wcag";
import { OUT_OF_CREDITS } from "../llm/types";
import { languageName } from "../persona/language";
import type { CustomerUnit, Finding, Session } from "../types";
import { renderFixFirst, shotPath } from "./fix-first";
import { plain, plainParagraphs } from "./text";
import { customersOf, renderJourneys, renderTested, testersOf } from "./two-ways";

/** Of a tester's long session, the steps that led up to what it found. */
const LAST_STEPS = 10;

export interface ReportInput {
  targetUrl: string;
  goal: string;
  sessions: Session[];
  findings: Finding[];
  units?: CustomerUnit[];
  usage?: { inputTokens: number; outputTokens: number; costUsd?: number };
  model?: string;
}

function renderCost(usage: ReportInput["usage"], model?: string): string[] {
  if (!usage || usage.inputTokens + usage.outputTokens === 0) return [];
  const tokens = `${usage.inputTokens.toLocaleString("en-US")} input + ${usage.outputTokens.toLocaleString("en-US")} output tokens${model ? ` on ${model}` : ""}`;
  return [`Cost: ${usage.costUsd !== undefined ? `$${usage.costUsd.toFixed(4)}` : "unknown"} (${tokens})  `];
}

/** Noticed as the agent first arrived, so no step led to it, and the first picture was taken after its first step. */
function noticedOnArrival(f: Finding, session: Session): boolean {
  const said = session.steps[0]?.problem;
  return f.kind === "reported" && f.evidence[0].stepIndex === 0 && !!said && headline(said.what) === f.title;
}

function renderFinding(f: Finding, sessions: Session[]): string {
  const lines = [
    `### [${f.severity.toUpperCase()}] ${plain(f.title)}`,
    "",
    plainParagraphs(f.detail),
    "",
    f.kind === "reported"
      ? `Noted by ${f.hitBy.length === 1 ? "one agent" : `${f.hitBy.length} agents`} (${f.confidence} confidence). Check it by hand.`
      : f.hitBy.every((id) => sessions.find((s) => s.agentId === id)?.tester === "sweep")
      ? `Measured by the page check on ${f.pagePath}.`
      : MEASURED.has(f.kind)
      ? `Measured by the browser on ${f.pagePath}, by ${f.hitBy.length} of ${f.visitors} agents who visited it.`
      : `Hit by ${f.hitBy.length} of ${f.visitors} agents who visited ${f.pagePath} (${f.confidence} confidence).`,
  ];
  if (f.wcag?.length) lines.push("", `Related WCAG 2.2: ${f.wcag.map(describeCriterion).join(", ")}, for a person to check.`);
  const ev = f.evidence[0];
  const session = sessions.find((s) => s.agentId === ev?.agentId);
  if (ev && session && noticedOnArrival(f, session)) lines.push("", "Noticed on the first page, before the first step.");
  else if (ev && session) {
    const all = session.steps.slice(0, ev.stepIndex + 1);
    // The page check's steps don't build on each other; only the last matters.
    const steps = session.tester === "sweep" ? [] : session.tester ? all.slice(-LAST_STEPS) : all;
    if (steps.length) lines.push("", `Reproduction (${plain(session.personaName)}${steps.length < all.length ? `, after ${all.length - steps.length} earlier steps; all are in sessions.json` : ""}):`, "");
    for (const step of steps) {
      lines.push(`${step.index + 1}. ${plain(describeAction(step.action, step.observation))} — "${plain(step.reasoning)}"`);
    }
    const shot = session.steps[ev.stepIndex]?.screenshotPath;
    if (shot) lines.push("", `Screenshot: ${shotPath(shot)}`);
  }
  return lines.join("\n");
}

const STOP_VERB: Partial<Record<Session["outcome"], string>> = {
  gave_up: "gave up",
  error: "stopped with an error",
  budget_exhausted: "ran out of steps",
  not_invited: "never got an invite",
  cancelled: "was cancelled",
};

const OWNER_VERB: Record<Session["outcome"], string> = {
  success: "succeeded",
  gave_up: "gave up",
  error: "hit an engine error",
  budget_exhausted: "ran out of steps",
  not_invited: "never got an invite",
  cancelled: "was cancelled",
};

// One line per business crew: did the owner get through, and did the team get in?
function renderUnits(units: CustomerUnit[], sessions: Session[]): string[] {
  const crews = units.filter((u) => u.kind === "business");
  if (!crews.length) return [];
  const lines = crews.map((u) => {
    const mine = sessions.filter((s) => s.unitId === u.id);
    const owner = mine.find((s) => s.agentId === u.owner.id);
    const team = mine.filter((s) => s.agentId !== u.owner.id);
    const inTeam = team.filter((s) => s.outcome === "success").length;
    const missing = team.filter((s) => s.outcome !== "success").map((s) => plain(`${s.personaName}: ${s.outcomeNote}`));
    const b = u.business;
    const head = `**${b.name}** (${b.archetype}, ~${b.size} people, $${b.monthlyBudget}/mo): owner ${u.owner.name} ${owner ? OWNER_VERB[owner.outcome] : "did not run"}`;
    if (!team.length) return `- ${head}`;
    return `- ${head}; ${inTeam} of ${team.length} teammates got in${missing.length ? ` (${missing.join("; ")})` : ""}`;
  });
  return [`## Customer units`, "", ...lines, ""];
}

// Access need and first language, e.g. "screen reader, Arabic".
const needLabel = (s: Session) =>
  [s.inclusion?.replace(/_/g, " "), s.device, s.language && s.language !== "en" ? languageName(s.language) : ""].filter(Boolean).join(", ") || "—";

// How far an agent that didn't get there got, in the outcomes table: " (3 of 4 parts done)".
const partsDone = (s: Session) => (s.progress?.length ? ` (${s.progress.filter((p) => p.done).length} of ${s.progress.length} parts done)` : "");

// The agents' own reasons are often the clearest statement of a blocker.
function renderStops(sessions: Session[]): string {
  const lines = customersOf(sessions).flatMap((s) => {
    const verb = STOP_VERB[s.outcome];
    if (!verb) return [];
    const last = s.steps.at(-1)?.observation.url;
    let where = "";
    try {
      where = last ? ` on ${new URL(last).pathname}` : "";
    } catch {
      where = "";
    }
    const progress = describeProgress(s);
    return [`- **${plain(s.personaName)}** ${verb}${where}: "${plain(s.outcomeNote)}"${progress ? ` ${plain(progress)}` : ""}`];
  });
  return lines.length ? lines.join("\n") : "_Every agent reached its goal._";
}

const MISSING_KEY_PREFIX = "missing key: ";
const MADE_UP_SITE_PREFIX = "made-up site: ";

/** Why the test environment, not the app, explains a failure: blocked hosts, a missing key, a made-up site. */
function sandboxCauseLine(f: Finding): string {
  const causes = f.sandboxCause ?? [];
  const hosts = causes.filter((c) => !c.startsWith(MISSING_KEY_PREFIX) && !c.startsWith(MADE_UP_SITE_PREFIX));
  const said = causes.filter((c) => c.startsWith(MISSING_KEY_PREFIX)).map((c) => `"${c.slice(MISSING_KEY_PREFIX.length)}"`);
  const sites = causes.filter((c) => c.startsWith(MADE_UP_SITE_PREFIX)).map((c) => c.slice(MADE_UP_SITE_PREFIX.length));
  return [
    hosts.length ? `Blocked at the same moment: ${hosts.join(", ")}.` : "",
    said.length ? `The app said a key or setting is missing: ${said.join("; ")}.` : "",
    sites.length ? `The app couldn't reach the website the agent made up for its company: ${sites.join(", ")}.` : "",
    `Hit by ${f.hitBy.length} of ${f.visitors} agents who visited ${f.pagePath}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

// Agents the AI provider stopped for lack of credit: the run is incomplete, and not because of the app.
function renderOutOfCredits(sessions: Session[]): string[] {
  const stopped = sessions.filter((s) => s.outcome === "error" && s.outcomeNote.startsWith(OUT_OF_CREDITS));
  if (!stopped.length) return [];
  return [
    `## Run cut short`,
    "",
    `The AI provider account ran out of credits, so ${stopped.length} of ${sessions.length} agents stopped early: ${stopped.map((s) => s.personaName).join(", ")}. That is not the app's doing. Findings cover only the steps they took. Top up the account and run again.`,
    "",
  ];
}

// Failures the test environment explains (it blocked an outbound call, or has no key the app
// needs): likely not the app's fault.
function renderSandboxCaused(caused: Finding[]): string[] {
  if (!caused.length) return [];
  return [
    `## Caused by the test environment`,
    "",
    `The test environment blocks the app from reaching real outside services and has none of its secret keys, so nothing leaks and nothing is charged. Each of these failures happened while it was blocking a call, or the app said a key was missing, or it couldn't reach a website the agent made up, so they probably don't happen on the real app. Check there if in doubt.`,
    "",
    ...caused.flatMap((f) => [`### ${plain(f.title)}`, "", plainParagraphs(f.detail), "", plain(sandboxCauseLine(f)), ""]),
  ];
}

export function renderReport(input: ReportInput): string {
  const caused = input.findings.filter((f) => f.sandboxCause);
  const real = input.findings.filter((f) => !f.sandboxCause);
  const confident = real.filter((f) => f.confidence !== "low");
  const low = real.filter((f) => f.confidence === "low");
  const customers = customersOf(input.sessions);
  const testers = testersOf(input.sessions).filter((s) => s.tester !== "sweep").length;
  const count = (s: Finding["severity"]) => confident.filter((f) => f.severity === s).length;

  return [
    `# Debutly Report`,
    "",
    `> Simulated evidence — not real traction. Findings come from AI agents, not real users.`,
    "",
    `Target: ${input.targetUrl}  `,
    ...(input.goal ? [`Goal: ${input.goal}  `] : []),
    `Agents: ${[customers.length ? `${customers.length} customer${customers.length === 1 ? "" : "s"}` : "", testers ? `${testers} tester${testers === 1 ? "" : "s"} and the page check` : ""].filter(Boolean).join(", ")}  `,
    ...renderCost(input.usage, input.model),
    `Findings: ${count("blocker")} blocker, ${count("major")} major, ${count("minor")} minor (${low.length} low-confidence${caused.length ? `, ${caused.length} caused by the test environment` : ""})`,
    "",
    ...renderOutOfCredits(input.sessions),
    ...renderFixFirst(input.sessions, input.findings, needLabel),
    ...renderUnits(input.units ?? [], input.sessions),
    ...renderJourneys(input.sessions, needLabel),
    ...renderTested(input.sessions),
    ...(customers.length ? [
    `## Agent outcomes`,
    "",
    `| Persona | Role | Needs | Outcome | Note |`,
    `|---|---|---|---|---|`,
    ...customers.map((s) => `| ${[s.personaName, s.role ?? "—", needLabel(s), `${s.outcome}${partsDone(s)}`, s.outcomeNote].map(plain).join(" | ")} |`),
    "",
    `## Where agents stopped`,
    "",
    renderStops(input.sessions),
    "",
    ] : []),
    `## Findings`,
    "",
    ...(input.findings.some((f) => f.wcag?.length)
      ? [
          `WCAG references point to what a person should check. Debutly doesn't test conformance, and a run without such findings says nothing about it.`,
          "",
        ]
      : []),
    confident.length ? confident.map((f) => renderFinding(f, input.sessions)).join("\n\n") : "_None._",
    "",
    `## Low-confidence findings`,
    "",
    `Few of the agents that reached these pages hit these issues. They may be agent errors rather than product bugs.`,
    "",
    low.length ? low.map((f) => renderFinding(f, input.sessions)).join("\n\n") : "_None._",
    "",
    ...renderSandboxCaused(caused),
    "---",
    "",
    "Rehearsed with [Debutly](https://debutly.dev).",
    "",
  ].join("\n");
}
