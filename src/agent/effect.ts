import type { Action, ActionResult, InteractiveElement, Observation, Signal } from "../types";
import { controlLabel, type StepView } from "./label";

const pathOf = (url: string) => {
  try {
    const u = new URL(url);
    return u.pathname;
  } catch {
    return url;
  }
};

const MAX_LISTED = 4;
const MAX_LINE = 80;

type Label = (e: InteractiveElement) => string;

/** Controls in `a` beyond those in `b`, counting copies: a second "Untitled" row is new. */
function beyond(a: InteractiveElement[], b: InteractiveElement[], controlOf: Label): InteractiveElement[] {
  const left = new Map<string, number>();
  for (const e of b) left.set(controlOf(e), (left.get(controlOf(e)) ?? 0) + 1);
  return a.filter((e) => {
    const n = left.get(controlOf(e)) ?? 0;
    if (n > 0) left.set(controlOf(e), n - 1);
    return n === 0;
  });
}

/** Controls still there whose state changed: a Save button now enabled, a box now checked. */
function stateChanges(before: InteractiveElement[], after: InteractiveElement[], controlOf: Label): string[] {
  const out: string[] = [];
  for (const a of after) {
    const b = before.find((e) => controlOf(e) === controlOf(a));
    if (!b) continue;
    if (!!b.disabled !== !!a.disabled) out.push(`now ${a.disabled ? "disabled" : "enabled"} ${controlOf(a)}`);
    if (b.checked !== undefined && a.checked !== undefined && b.checked !== a.checked) out.push(`now ${a.checked ? "checked" : "unchecked"} ${controlOf(a)}`);
    if (b.expanded !== undefined && a.expanded !== undefined && b.expanded !== a.expanded) out.push(`now ${a.expanded ? "open" : "closed"} ${controlOf(a)}`);
  }
  return out;
}

/** Controls that came onto the screen, or left it, as a menu's links do when it opens or closes. */
function moved(before: InteractiveElement[], after: InteractiveElement[], controlOf: Label, away: boolean): string[] {
  return after.filter((a) => !!a.offscreen === away && before.some((b) => !!b.offscreen !== away && controlOf(b) === controlOf(a))).map(controlOf);
}

const listed = (items: string[]) => items.slice(0, MAX_LISTED).join(", ") + (items.length > MAX_LISTED ? `, and ${items.length - MAX_LISTED} more` : "");

/**
 * What changed on the page, as a person would notice it: controls that appeared or went, state
 * that changed, and new lines of text. Told only "the page changed", agents missed a password
 * field that had appeared, pressed "Create company" seven times without seeing seven new rows,
 * and kept retyping values while waiting for a Save button to wake up.
 */
function whatChanged(before: Observation, after: Observation, controlOf: Label): string {
  const appeared = beyond(after.elements, before.elements, controlOf);
  const gone = beyond(before.elements, after.elements, controlOf);
  const names = new Set(after.elements.map((e) => e.name));
  const had = new Set(before.text.split("\n").map((l) => l.trim()));
  const newText = [...new Set(after.text.split("\n").map((l) => l.trim()))].filter((l) => l && !had.has(l) && !names.has(l)).map((l) => `"${l.slice(0, MAX_LINE)}"`);
  const came = moved(before.elements, after.elements, controlOf, false);
  const left = moved(before.elements, after.elements, controlOf, true);
  const parts = [
    came.length ? `now on the screen ${listed(came)}` : "",
    left.length ? `no longer on the screen ${listed(left)}` : "",
    appeared.length ? `new ${listed(appeared.map(controlOf))}` : "",
    gone.length ? `gone ${listed(gone.map(controlOf))}` : "",
    ...stateChanges(before.elements, after.elements, controlOf).slice(0, MAX_LISTED),
    newText.length ? `new text ${listed(newText)}` : "",
  ].filter(Boolean);
  return parts.length ? `the page changed: ${parts.join("; ")}` : "";
}

// What a person would notice after acting: where they are now, whether anything changed,
// and whether something visibly broke. Without this, agents retry dead buttons forever.
// Controls are named as the agent meets them, as in its step message.
export function describeEffect(action: Action, before: Observation, after: Observation, signals: Signal[], result: ActionResult, view: StepView = {}): string {
  if (result.blocked) return `blocked: ${result.blocked}`;
  // On a slow connection a click can land late: pressed again, the button is gone because the page
  // moved on. Told only "failed", an agent thought onboarding had stuck and waited five steps on the
  // next page (2026-11-04).
  if (result.error) return `failed: ${result.error}${pathOf(after.url) !== pathOf(before.url) ? `; now on ${pathOf(after.url)}` : ""}`;
  // check_email reports its own result; done ends the session.
  if (action.type === "done" || action.type === "check_email") return "";

  const parts: string[] = [];
  if (result.newTab) parts.push(result.newTab.followed ? "it opened a new tab, now in front" : `it opened ${result.newTab.url} in a new tab, outside this product; you are still on this page`);
  if (result.enterIgnored) parts.push("Enter did nothing on it, so Space was pressed instead");
  if (result.invalid?.length) parts.push(`the browser stopped the form and said: ${result.invalid.join("; ")}`);
  const changed = whatChanged(before, after, (e) => controlLabel(e, view.screenReader));
  if (pathOf(after.url) !== pathOf(before.url)) parts.push(`now on ${pathOf(after.url)}`);
  else if (changed) parts.push(changed);
  else if (after.text !== before.text) parts.push("the page changed");
  else if (action.type !== "fill" && !result.invalid?.length && !result.newTab && !signals.some((s) => s.kind === "download")) parts.push("nothing visibly changed");

  const slow = signals.find((s) => s.kind === "slow_load" && s.followed);
  if (slow?.kind === "slow_load") parts.push(slow.finished ? `it took ${Math.round(slow.ms / 1000)} seconds` : `still nothing after ${Math.round(slow.ms / 1000)} seconds`);
  if (signals.some((s) => s.kind === "live_link")) parts.push("that link leaves the test copy for the live site, so you were brought back");

  for (const s of signals) if (s.kind === "download") parts.push(`a file downloaded: ${s.filename}${s.text ? ` (${s.lines} line${s.lines === 1 ? "" : "s"}), which begins:\n${s.text}\n` : ""}`);

  for (const s of signals) if (s.kind === "dialog") parts.push(`a ${s.dialogType} dialog said "${s.message}" (answered OK)`);
  if (signals.some((s) => s.kind === "page_error")) parts.push("a JavaScript error occurred");
  // An app answers a failed request with 200 OK and an error in its reply (GraphQL): what a person
  // sees is the page not moving on, so the message is the one thing that says why. Told
  // (2026-11-04) the Continue that did nothing for a teammate, after 5 retries.
  for (const s of signals) if (s.kind === "api_error") parts.push(`the server answered with an error: "${s.message}"`);
  // Only the server failing: a person never sees a status code, and apps answer 404 or 401 as part
  // of working (a setting never saved yet). Told "a request failed (HTTP 404)" after each click, an
  // agent decided onboarding was broken (2026-10-25). The report still lists those answers.
  const failed = [
    ...new Set(
      signals
        .filter((s) => s.kind === "http_error" && s.status >= 500 && pathOf(s.requestUrl) !== "/favicon.ico")
        .map((s) => (s.kind === "http_error" ? s.status : 0)),
    ),
  ];
  for (const status of failed) parts.push(`a request failed (HTTP ${status})`);

  return parts.join("; ");
}
