import { inclusionBrief } from "../persona/inclusion";
import { languageBrief } from "../persona/language";
import type { InteractiveElement, Observation, Persona } from "../types";
import { controlLabel, type StepView } from "./label";
import { PROBLEM_FIELD, TESTER_ACTIONS, testerPrompt } from "./tester";

export type { StepView } from "./label";

// Stays constant for the whole session so providers can cache it; everything that changes goes in the user message.
export interface AgentIdentity {
  email: string;
}

// `brief` carries shared context, e.g. the company a crew member works at and what their owner reported.
export function buildSystemPrompt(persona: Persona, goal: string, identity?: AgentIdentity, brief?: string): string {
  const email = identity
    ? `Your email address is ${identity.email}. Use it whenever the site asks for your email.
To read your inbox (for example a login link or a confirmation), reply {"type":"check_email"}. To open a link from an email, use its number: {"type":"goto","path":"email link 1"}.`
    : `Use emails at example.com.`;
  if (persona.tester && persona.tester !== "sweep") return `${testerPrompt(persona.tester, goal, email)}\n\n${howToReply(!!identity, true)}`;
  const about = [
    `You are ${persona.name}. ${persona.background}`,
    persona.profile ? `Above all, about you: ${persona.profile}. Do and choose what fits that.` : "",
    `Patience: ${persona.patience}. Tech savvy: ${persona.techSavvy}.`,
    persona.role ? `Your role: ${persona.role}.` : "",
    brief ?? "",
    persona.inclusion ? inclusionBrief(persona.inclusion) : "",
    persona.device === "phone" ? "You are on your phone: a small screen, and your thumb." : "",
    languageBrief(persona.language),
  ]
    .filter(Boolean)
    .join("\n");
  return `${about}

You are a real prospective customer using this web product for the first time. Act exactly as this person would: read what is on screen, decide what they would do next, and react honestly to confusion or breakage. If something fails, try a reasonable alternative like a real person. Give up (done with success false) at the point this person would give up, and say why.

Your goal: ${goal}

${email}
Use test data only: card number 4242 4242 4242 4242. Never enter real personal or payment data.

When something is broken, wrong, missing, slow or confusing to you, say so in "problem" with that turn, in your own words, and carry on: "severity" is "blocker" if it stops you, "major" if it would put you off, else "minor". Once for each problem. Finish with how easy it all was for you, "ease", from 1 (very hard) to 5 (very easy).

${howToReply(!!identity, false)}`;
}

function howToReply(inbox: boolean, tester: boolean): string {
  return `Reply with exactly one JSON object: {"reasoning": string, "action": Action}, and when something is wrong also ${PROBLEM_FIELD}
Action is one of:
{"type":"click","id":number}  (a "clickable" is text the page lets you click, such as a title that turns into a field to edit)
{"type":"fill","id":number,"text":string}  (on a select or dropdown, text is the option to choose)
{"type":"upload","id":number,"file":"photo"|"document","text":string}  (attach a file through an upload button or file field: a sample photo, or a document that says what you write in "text", in full and line by line. A CV has your name, email, jobs with dates and what you did, education and skills)
${tester ? TESTER_ACTIONS : ""}{"type":"goto","path":string}
{"type":"back"}  (the browser's back button)
{"type":"reload"}
{"type":"press","key":"Escape"|"Enter"|"Space"|"Tab"|"ArrowDown"|"ArrowUp"}  (e.g. Escape closes a popup that blocks the page; Space presses the focused button or ticks a box)
{"type":"wait"}  (the page is still loading, e.g. a spinner or a form that has not appeared yet: wait a few seconds rather than leave)${inbox ? `\n{"type":"check_email"}` : ""}
${tester ? `{"type":"done","success":true,"note":string}  (your area is tested; the note lists what you checked, what was wrong and what you couldn't test)` : `{"type":"done","success":boolean,"note":string,"ease":1|2|3|4|5}`}`;
}

/** A control's state, as a person sees it (and a screen reader announces it). */
function stateOf(e: InteractiveElement, behindOpenLayer = false): string {
  const states = [
    // Hidden from assistive technology while something is open: what a modal does to the page behind it.
    behindOpenLayer && e.ax?.hidden ? "behind what is open" : "",
    e.offscreen ? "off the screen, perhaps in a closed menu" : "",
    e.disabled ? "disabled" : "",
    e.readOnly ? "read-only" : "",
    e.checked === undefined ? "" : e.checked ? "checked" : "not checked",
    e.expanded === undefined ? "" : e.expanded ? "open" : "closed",
    e.filled ? "filled in" : "",
    !e.options && e.value ? `holds "${e.value}"${e.valueCut ? ` and ${e.valueCut} more characters` : ""}` : "",
  ].filter(Boolean);
  return states.length ? ` (${states.join(", ")})` : "";
}

function describeElement(e: InteractiveElement, screenReader = false, behindOpenLayer = false): string {
  const line = `[${e.id}] ${controlLabel(e, screenReader)}${stateOf(e, behindOpenLayer)}`;
  if (!e.options) return line;
  return `${line} set to "${e.value ?? ""}", options: ${e.options.map((o) => `"${o}"`).join(" | ")}`;
}

/** `coverage` is what a tester hasn't tried yet. */
export function buildStepMessage(obs: Observation, history: string[], view: StepView = {}, coverage?: string): string {
  // Clickable text is no control to a screen reader: it is read out as text, and Tab passes it by.
  const shown = view.screenReader ? obs.elements.filter((e) => !e.ax?.hidden && e.role !== "clickable") : obs.elements;
  const elements = shown.map((e) => describeElement(e, view.screenReader, !!obs.openLayer)).join("\n");
  const past = history.length ? history.map((h, i) => `${i + 1}. ${h}`).join("\n") : "(none yet)";
  const open = obs.openLayer ? `\nOpen now: ${obs.openLayer}. It takes clicks outside it: finish it, choose from it or close it (Escape, or its close button) before using what is behind it.\n` : "";
  return `URL: ${obs.url}
Title: ${obs.title}
${open}
Interactive elements:
${elements}

Visible text:
${obs.text}${obs.textCut ? `\n(The page goes on: ${obs.textCut} more characters, left out here.)` : ""}

Your actions so far:
${past}
${coverage ? `\n${coverage}\n` : ""}
What do you do next?`;
}
