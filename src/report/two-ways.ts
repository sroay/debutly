import { Coverage } from "../agent/coverage";
import { pageKind } from "../agent/progress";
import { coversOf } from "../agent/tester";
import { loadsOf, pressedInVain } from "../detect/findings";
import { sentences } from "../detect/headline";
import type { Session, Step } from "../types";
import { plain } from "./text";

const MAX_STOPS = 12;
const MAX_PATHS = 12;
/** A page or an answer quicker than this is not worth a word. */
const NOTICED_MS = 3_000;

const pathOf = (url: string) => (URL.canParse(url) ? new URL(url).pathname : url);
const seconds = (ms: number) => (ms < 9_950 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`);

export const customersOf = (sessions: Session[]) => sessions.filter((s) => !s.tester);
export const testersOf = (sessions: Session[]) => sessions.filter((s) => s.tester);
/** Ended by the engine or by whoever ran it, not by the agent. */
export const wasCutShort = (s: Session) => s.outcome === "error" || s.outcome === "cancelled";

/** What was pressed to get from one page to the next. */
function pressed(step: Step): string {
  const { action, observation } = step;
  switch (action.type) {
    case "click": {
      const el = observation.elements.find((e) => e.id === action.id);
      return el?.name ? `"${el.name.replace(/\s+/g, " ").trim().slice(0, 40)}"` : "a button without a name";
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
  const pages: { what: string; ms: number; came: boolean }[] = s.steps.flatMap((st) => [
    ...loadsOf(st).map((l) => ({ what: pathOf(l.url), ms: l.ms, came: true })),
    // A page that came is among the loads already, unless it was the first.
    ...st.signals.flatMap((g) => (g.kind === "slow_load" && (g.request || !g.followed || !g.finished) ? [{ what: g.request ? `an answer from ${pathOf(g.request)}` : pathOf(g.url), ms: g.ms, came: g.finished }] : [])),
  ]);
  const waits = s.steps.filter((st) => st.action.type === "wait").length;
  const slowest = pages.sort((a, b) => b.ms - a.ms)[0];
  const parts = [
    slowest && slowest.ms >= NOTICED_MS ? `Slowest: ${slowest.what}, ${slowest.came ? "" : "which hadn't arrived after "}${seconds(slowest.ms)}.` : pages.length ? "Every page came quickly." : "",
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
      const dead = s.steps.filter((st, i) => pressedInVain(st, s.steps[i + 1])).length;
      const failed = s.steps.filter((st) => st.error).length;
      const said = s.steps.flatMap((st) => (st.problem ? [`${plain(st.problem.what)} (${pathOf(st.observation.url)})`] : []));
      const needs = [s.profile, needLabel(s)].filter((x) => x && x !== "—").join("; ");
      return [
        `**${plain(s.personaName)}**${needs ? ` (${plain(needs)})` : ""} ${REACHED[s.outcome]} in ${s.steps.length} step${s.steps.length === 1 ? "" : "s"}${ease ? `, and found it ${EASE[ease]} (${ease} of 5)` : ""}.`,
        "",
        `- Way through: ${plain(journey(s))}`,
        ...(waiting(s) ? [`- Waiting: ${plain(waiting(s))}`] : []),
        ...(dead || failed ? [`- ${[dead ? `${dead} press${dead === 1 ? "" : "es"} did nothing` : "", failed ? `${failed} thing${failed === 1 ? "" : "s"} couldn't be done` : ""].filter(Boolean).join(", ")}.`] : []),
        ...(said.length ? [`- Noted on the way: ${said.join("; ")}`] : []),
        "",
      ];
    }),
  ];
}

const UNTESTED = /^[\s#_•-]*(?:not (?:yet )?(?:tested|checked|covered)|untested|(?:I )?(?:could not|couldn['’]t|did not|didn['’]t|was unable to) (?:test|check|cover|try|reach|get to))\b\s*:?[\s_]*/i;
const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+/;

/** What a tester said at the end, and apart from it what it says it didn't test: a sentence, or a list under those words. */
function closingWords(s: Session): { said: string; untested: string } {
  const said: string[] = [];
  const untested: string[] = [];
  let listing = false;
  for (const line of s.outcomeNote.split(/\n+/).filter((l) => l.trim())) {
    if (listing && LIST_ITEM.test(line)) {
      untested.push(line.replace(LIST_ITEM, "").trim());
      continue;
    }
    const all = sentences(line.replace(/\*/g, "")).flatMap((x) => x.split(/(?:;|\s[-–—])\s+(?=not tested:)/i));
    said.push(...all.filter((x) => !UNTESTED.test(x)));
    const left = all.filter((x) => UNTESTED.test(x)).map((x) => x.replace(UNTESTED, ""));
    if (left.join("")) untested.push(left.join(" "));
    listing = left.length > 0 && !left.at(-1);
  }
  return { said: said.join(" "), untested: untested.join(", ") };
}

function testerLines(s: Session, cover: Coverage, controls: number): string[] {
  const name = `- **${plain(s.personaName)}**`;
  if (s.tester === "sweep") return [`${name} (every page it could find, measured without AI): ${plain(s.outcomeNote)}`];
  const noted = s.steps.filter((st) => st.problem).length;
  const counts = `${name} (${plain(coversOf(s.tester!))}): ${s.steps.length} step${s.steps.length === 1 ? "" : "s"}, ${cover.opened.length} page${cover.opened.length === 1 ? "" : "s"}, ${controls} button${controls === 1 ? "" : "s"} and fields used, ${noted} problem${noted === 1 ? "" : "s"} noted.`;
  const left = `${s.steps.length ? "part of its" : "its"} area is untested.`;
  if (s.outcome === "error") return [`${counts} Stopped early by an engine error ("${plain(s.outcomeNote)}"), so ${left}`];
  if (s.outcome === "cancelled") return [`${counts} The run was stopped before it finished, so ${left}`];
  if (s.outcome === "budget_exhausted") return [`${counts} Ran out of steps, so parts of its area may be untested.`];
  const { said, untested } = closingWords(s);
  return [`${counts}${said ? ` In its words: "${plain(said)}"` : ""}`, ...(untested ? [`  - **Not tested:** ${plain(untested)}`] : [])];
}

/** What each tester covered, and what nobody did: a list of bugs says nothing about the pages nobody opened. */
export function renderTested(sessions: Session[]): string[] {
  const testers = testersOf(sessions);
  if (!testers.length) return [];
  const opened = new Set<string>();
  const linked = new Map<string, string>();
  const lines: string[] = [];
  // Customers open pages too, though only the testers are listed.
  for (const s of sessions) {
    const cover = new Coverage();
    const origin = URL.canParse(s.steps[0]?.observation.url ?? "") ? new URL(s.steps[0].observation.url).origin : "";
    const tried = new Set<string>();
    for (const [i, st] of s.steps.entries()) {
      if (!st.observation.url.startsWith(origin)) continue;
      cover.see(st.observation);
      const path = pathOf(st.observation.url);
      // Turned away at the door, a viewer hasn't seen the page.
      const refused = s.steps[i - 1]?.signals.some((g) => g.kind === "http_error" && (g.status === 401 || g.status === 403) && pathOf(g.requestUrl) === path);
      if (!refused) opened.add(pageKind(path));
      cover.act(st.observation, st.action);
      if ("id" in st.action) tried.add(`${pageKind(pathOf(st.observation.url))} ${pressed({ ...st, action: { type: "click", id: st.action.id } })}`);
    }
    for (const p of cover.links) linked.set(pageKind(p), p);
    if (s.tester) lines.push(...testerLines(s, cover, tried.size));
  }
  const missed = [...linked].filter(([kind]) => !opened.has(kind)).map(([, path]) => path);
  const cutShort = testers.some(wasCutShort) || !testers.some((s) => s.steps.length);
  return [
    `## What was tested`,
    "",
    ...lines,
    "",
    missed.length
      ? `Linked, but opened by nobody: ${missed.slice(0, MAX_PATHS).map(plain).join(", ")}${missed.length > MAX_PATHS ? `, and ${missed.length - MAX_PATHS} more` : ""}.`
      : cutShort
        ? "Testing was cut short, so there may be pages that nobody opened."
        : "Every page that a link led to was opened at least once.",
    "",
  ];
}
