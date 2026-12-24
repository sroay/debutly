import { Coverage } from "../agent/coverage";
import { pageKind } from "../agent/progress";
import { coversOf } from "../agent/tester";
import type { Session, Step } from "../types";

const MAX_STOPS = 12;
const MAX_PATHS = 12;
/** A page or an answer quicker than this is not worth a word. */
const NOTICED_MS = 3_000;

const pathOf = (url: string) => (URL.canParse(url) ? new URL(url).pathname : url);
const seconds = (ms: number) => (ms < 9_950 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`);
const oneLine = (s: string) => s.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();

export const customersOf = (sessions: Session[]) => sessions.filter((s) => !s.tester);
export const testersOf = (sessions: Session[]) => sessions.filter((s) => s.tester);

/** What was pressed to get from one page to the next. */
function pressed(step: Step): string {
  const { action, observation } = step;
  switch (action.type) {
    case "click": {
      const el = observation.elements.find((e) => e.id === action.id);
      return el?.name ? `"${oneLine(el.name).slice(0, 40)}"` : "a button without a name";
    }
    case "goto":
      return /^email link/i.test(action.path) || /^https?:/.test(action.path) ? "a link in an email" : "typed the address";
    case "back":
      return "back";
    case "press":
      return action.key;
    default:
      return action.type;
  }
}

/** "/ → "Start free" → /signup → "Create account" → /welcome": where each press took the customer. */
export function journey(s: Session): string {
  const stops: string[] = [];
  s.steps.forEach((step, i) => {
    const here = pathOf(step.observation.url);
    if (i === 0) stops.push(here);
    const next = s.steps[i + 1];
    if (next && pathOf(next.observation.url) !== here) stops.push(`${pressed(step)} → ${pathOf(next.observation.url)}`);
  });
  if (stops.length <= MAX_STOPS) return stops.join(" → ");
  const half = MAX_STOPS / 2;
  return [...stops.slice(0, half), `… (${stops.length - MAX_STOPS} more) …`, ...stops.slice(-half)].join(" → ");
}

/** The slowest page, and whatever else kept the customer waiting. */
function waiting(s: Session): string {
  const pages = s.steps.flatMap((st) => [...(st.load ? [{ what: pathOf(st.load.url), ms: st.load.ms }] : []), ...st.signals.flatMap((g) => (g.kind === "slow_load" && (g.request || !g.followed) ? [{ what: g.request ? `an answer from ${pathOf(g.request)}` : pathOf(g.url), ms: g.ms }] : []))]);
  const waits = s.steps.filter((st) => st.action.type === "wait").length;
  const slowest = pages.sort((a, b) => b.ms - a.ms)[0];
  const parts = [
    slowest && slowest.ms >= NOTICED_MS ? `Slowest: ${slowest.what}, ${seconds(slowest.ms)}.` : pages.length ? "Every page came quickly." : "",
    waits ? `Stopped to wait ${waits === 1 ? "once" : `${waits} times`}.` : "",
  ];
  return parts.filter(Boolean).join(" ");
}

const REACHED: Record<Session["outcome"], string> = {
  success: "got what they came for",
  gave_up: "gave up",
  budget_exhausted: "ran out of steps before getting there",
  error: "was cut short by an engine error",
  not_invited: "was never invited",
  cancelled: "was stopped",
};

const EASE = ["", "very hard", "hard", "so-so", "easy", "very easy"];
export function easeOf(s: Session): number | undefined {
  const last = s.steps.at(-1)?.action;
  return last?.type === "done" && last.ease !== undefined ? Math.round(last.ease) : undefined;
}

/** How the app was for each customer: where they went, how long they waited, how it felt. */
export function renderJourneys(sessions: Session[], needLabel: (s: Session) => string): string[] {
  const customers = customersOf(sessions).filter((s) => s.steps.length);
  if (!customers.length) return [];
  return [
    `## How it was for each customer`,
    "",
    ...customers.flatMap((s) => {
      const ease = easeOf(s);
      const dead = s.steps.filter((st) => st.noEffect).length;
      const failed = s.steps.filter((st) => st.error).length;
      const said = s.steps.flatMap((st) => (st.problem ? [`${oneLine(st.problem.what)} (${pathOf(st.observation.url)})`] : []));
      const needs = [s.profile, needLabel(s)].filter((x) => x && x !== "—").join("; ");
      return [
        `**${s.personaName}**${needs ? ` (${oneLine(needs)})` : ""} ${REACHED[s.outcome]} in ${s.steps.length} step${s.steps.length === 1 ? "" : "s"}${ease ? `, and found it ${EASE[ease]} (${ease} of 5)` : ""}.`,
        "",
        `- Way through: ${oneLine(journey(s))}`,
        ...(waiting(s) ? [`- Waiting: ${waiting(s)}`] : []),
        ...(dead || failed ? [`- ${[dead ? `${dead} press${dead === 1 ? "" : "es"} did nothing` : "", failed ? `${failed} thing${failed === 1 ? "" : "s"} couldn't be done` : ""].filter(Boolean).join(", ")}.`] : []),
        ...(said.length ? [`- Noted on the way: ${said.join("; ")}`] : []),
        "",
      ];
    }),
  ];
}

/** What each tester covered, and what nobody did: a list of bugs says nothing about the pages nobody opened. */
export function renderTested(sessions: Session[]): string[] {
  const testers = testersOf(sessions);
  if (!testers.length) return [];
  const opened = new Set<string>();
  const linked = new Map<string, string>();
  const lines = testers.map((s) => {
    const cover = new Coverage();
    const origin = URL.canParse(s.steps[0]?.observation.url ?? "") ? new URL(s.steps[0].observation.url).origin : "";
    let controls = 0;
    const tried = new Set<string>();
    for (const st of s.steps) {
      if (!st.observation.url.startsWith(origin)) continue;
      cover.see(st.observation);
      cover.act(st.observation, st.action);
      if ("id" in st.action) tried.add(`${pageKind(pathOf(st.observation.url))} ${pressed({ ...st, action: { type: "click", id: st.action.id } })}`);
    }
    controls = tried.size;
    for (const p of cover.opened) opened.add(p);
    for (const p of cover.unopened()) linked.set(pageKind(p), p);
    const area = s.tester === "sweep" ? "every page it could find, measured without AI" : coversOf(s.tester!);
    const noted = s.steps.filter((st) => st.problem).length;
    const counts = s.tester === "sweep" ? s.outcomeNote : `${s.steps.length} steps, ${cover.opened.length} pages, ${controls} buttons and fields used, ${noted} problem${noted === 1 ? "" : "s"} noted.`;
    const note = s.tester === "sweep" ? "" : s.outcome === "budget_exhausted" ? " Ran out of steps, so parts of its area may be untested." : ` In its words: "${oneLine(s.outcomeNote)}"`;
    return `- **${s.personaName}** (${area}): ${counts}${note}`;
  });
  const missed = [...linked].filter(([kind]) => !opened.has(kind)).map(([, path]) => path);
  return [
    `## What was tested`,
    "",
    ...lines,
    "",
    missed.length ? `Linked, but opened by nobody: ${missed.slice(0, MAX_PATHS).join(", ")}${missed.length > MAX_PATHS ? `, and ${missed.length - MAX_PATHS} more` : ""}.` : "Every page that a link led to was opened at least once.",
    "",
  ];
}
