/** Accessibility & inclusion needs every run includes by default. */
export const INCLUSION_NEEDS = ["screen_reader", "low_vision", "slow_connection", "non_native_english"] as const;
export type InclusionNeed = (typeof INCLUSION_NEEDS)[number];

/** What a tester works through, each with its own brief (src/agent/tester.ts). */
export const TESTER_AREAS = ["pages", "forms", "accounts", "data", "design"] as const;
export type TesterArea = (typeof TESTER_AREAS)[number];

/** What one tester looks at: areas Debutly knows, or something the team described itself. */
export interface Tester {
  areas: TesterArea[];
  view?: string;
}

/** Who a run sends: customers who want something from the app, testers who look for what is wrong with it, or both. */
export const RUN_AS = ["customer", "tester", "both"] as const;
export type RunAs = (typeof RUN_AS)[number];

export interface Persona {
  id: string;
  name: string;
  background: string;
  goal: string;
  patience: "low" | "medium" | "high";
  techSavvy: "low" | "medium" | "high";
  /** Who the team asked for ("looking for a first job in finance"), when they described each customer. */
  profile?: string;
  /** Job role inside a business crew, e.g. "Owner" or "Content writer". */
  role?: string;
  inclusion?: InclusionNeed;
  /** First language, as a lang code ("ar"); English when unset. */
  language?: string;
  /** Uses the site on a phone. */
  device?: "phone";
  /** Not a customer but a tester, and of what; "sweep" is the page check, which no model plays. */
  tester?: Tester | "sweep";
}

export interface Business {
  name: string;
  /** agency, SME, small business, freelancer, startup, enterprise team… */
  archetype: string;
  /** Role-played headcount; the crew itself is capped. */
  size: number;
  /** Monthly budget ceiling for tools like this, in USD. */
  monthlyBudget: number;
  goal: string;
}

/** Who a simulation run models: one person (B2C) or a business crew of owner + employees (B2B). */
export type CustomerUnit =
  | { kind: "individual"; id: string; person: Persona }
  | { kind: "business"; id: string; business: Business; owner: Persona; employees: Persona[] };

/** Keys a person uses to drive popups and forms; nothing that could close tabs or run shortcuts. */
export const PRESS_KEYS = ["Escape", "Enter", "Space", "Tab", "ArrowDown", "ArrowUp"] as const;
export type PressKey = (typeof PRESS_KEYS)[number];

/** What goes into one field. */
export interface Fill {
  id: number;
  text: string;
}

/** Every field an action fills in, in order; none when it isn't a fill. */
export const fillsOf = (action: Action): Fill[] => (action.type === "fill" ? [{ id: action.id, text: action.text }, ...(action.more ?? [])] : []);

export type Action =
  // twice: pressed again at once, as an impatient person does.
  | { type: "click"; id: number; twice?: boolean }
  // more: the rest of the form, filled in on the same turn. A tester's steps went on typing (2026-12-25).
  | { type: "fill"; id: number; text: string; more?: Fill[] }
  // file: which sample to attach (a photo, or a document such as a CV); by default what the field accepts.
  // text: what the document says, written by the agent (its own CV). Without it five job seekers, a nurse
  // and an accountant among them, all sent in the same marketing CV (2026-12-25).
  | { type: "upload"; id: number; file?: "photo" | "document"; text?: string }
  | { type: "goto"; path: string }
  // to: another address of the agent's own (name+2@…), for a second account.
  | { type: "check_email"; to?: string }
  | { type: "press"; key: PressKey }
  | { type: "back" }
  | { type: "reload" }
  | { type: "screen"; size: "phone" | "desktop" }
  | { type: "wait" }
  // ease: how easy it was, from 1 (very hard) to 5 (very easy), in a customer's own view.
  | { type: "done"; success: boolean; note: string; ease?: number };

/** Something an agent noticed was wrong, said on the turn it noticed it. */
export interface Problem {
  what: string;
  expected?: string;
  severity?: Severity;
}

/** What the page check looks at that no agent would notice, or only by luck. */
export type PageCheck = "broken_link" | "broken_image" | "missing_alt" | "pale_text" | "setting" | "open_page" | "phone_width" | "covered";

export type Signal =
  | { kind: "console_error"; message: string; url: string }
  | { kind: "page_error"; message: string; url: string }
  // startedAt/at (epoch ms) bracket the request, to match it against what a sandbox blocked meanwhile.
  // body: the start of a server error's response, which can say why (e.g. a missing API key).
  | { kind: "http_error"; status: number; requestUrl: string; url: string; startedAt?: number; at?: number; body?: string }
  | { kind: "dialog"; dialogType: string; message: string; url: string }
  // A reply that said 200 OK but carried an error and no result (a GraphQL "errors" list with no
  // "data"): the page shows nothing of it, so the browser's status codes never see it.
  | { kind: "api_error"; message: string; requestUrl: string; url: string }
  // A page that took long to arrive. finished: false when the agent's wait ran out first.
  // assets: the scripts and styles received by then, as sent, and how much of that came uncompressed.
  // followed: a page the agent went to from another, not the first. request: not a page but the
  // answer to something the page asked for, while the person waited.
  | { kind: "slow_load"; url: string; ms: number; finished: boolean; slowNetwork: boolean; followed?: true; request?: string; assets?: { files: number; bytes: number; uncompressedBytes: number } }
  // A link that led from the test copy to the product's own live site.
  | { kind: "live_link"; url: string; href: string }
  // Found by the page check. subject names the thing (a link's address, a setting), and with the check makes it one finding.
  | { kind: "check"; check: PageCheck; url: string; subject: string; title: string; detail: string; severity?: Severity }
  // A file the page handed over (a report, an export): the page itself often doesn't change.
  // text: how it begins, when it is text (a CSV), and its lines.
  | { kind: "download"; filename: string; url: string; text?: string; lines?: number };

/** What the browser tells assistive technology about an element. hidden: left out of the tree (e.g. aria-hidden). */
export interface AccessibleName {
  name: string;
  role: string;
  hidden: boolean;
  /** What a screen reader reads after the role (aria-describedby, a tooltip); absent when there's none. */
  description?: string;
  /** Hidden by aria-hidden on it or around it, rather than for another reason. */
  ariaHidden?: true;
}

export interface InteractiveElement {
  id: number;
  role: string;
  name: string;
  tag: string;
  /** What a field holds: a native select's chosen option, or a text field's text (never a password's). */
  value?: string;
  /** How many characters more a text field holds than `value` shows. */
  valueCut?: number;
  /** A native select's options, by label. */
  options?: string[];
  /** A password field with something typed in it. */
  filled?: true;
  /** Shown but not editable. */
  readOnly?: true;
  /** A checkbox, radio button or switch: on or off. */
  checked?: boolean;
  /** A control that opens something (a menu, a dropdown): open or closed. */
  expanded?: boolean;
  /** The browser's own accessible name and role (Chromium), as a screen reader would announce them. */
  ax?: AccessibleName;
  /** Named only by its placeholder: no label, aria-label or aria-labelledby. */
  nameFrom?: "placeholder";
  /** Disabled, so Tab skips it. */
  disabled?: true;
  /** Out of the tab order (tabindex -1, or inside an inert part of the page). */
  tabbable?: false;
  /** Beyond the edge of the screen where scrolling doesn't reach, as a closed side menu's links are. */
  offscreen?: true;
  /** Where a link leads: a path within the site, or a whole address outside it. */
  href?: string;
  /** A control with no text: the icon it shows, as its markup names it ("menu", "trash"). What a sighted person sees. */
  icon?: string;
}

export interface Observation {
  url: string;
  title: string;
  elements: InteractiveElement[];
  text: string;
  /** How many characters more the page has than `text` shows. */
  textCut?: number;
  /** The page's lang attribute ("" when missing), its text direction, and the share of its letters that are Arabic. */
  lang?: string;
  dir?: string;
  arabicShare?: number;
  /** The page's viewport setting when it stops pinch-zoom (user-scalable=no, maximum-scale under 2), else "". */
  zoomBlocked?: string;
  /** What is open over the page and takes clicks outside it, e.g. 'a dialog ("Welcome")' or "a dropdown list". */
  openLayer?: string;
}

export interface ActionResult {
  blocked?: string;
  error?: string;
  /** Keyboard only: what entirely hid the control once it had focus. */
  focusObscured?: string;
  /** Keyboard only: Enter did nothing on the button, and Space pressed it. */
  enterIgnored?: true;
  /** What the browser's own bubble said about fields a submit found invalid: '"Password": Please lengthen…'. */
  invalid?: string[];
  /** A button that sent nothing, left the page exactly as it was, and set off nothing beside it (a dialog, a download, a new tab, a sound, a print, the browser's bubble). */
  noEffect?: true;
  /** A new tab the action opened, and whether the agent went there (not when it led outside the product). */
  newTab?: { url: string; followed: boolean };
}

export interface Step extends ActionResult {
  index: number;
  observation: Observation;
  action: Action;
  reasoning: string;
  signals: Signal[];
  screenshotPath?: string;
  /** A goto to an address the agent typed itself, not a link from an email. */
  guessedUrl?: boolean;
  /** What the agent said was wrong as it took this step. */
  problem?: Problem;
  /** The page this step led to, and how long it took to arrive. A first step that led nowhere has the page the session opened on. */
  load?: { url: string; ms: number };
  /** On a first step that led to a page of its own (then in `load`): the page the session opened on. */
  firstLoad?: { url: string; ms: number };
}

/** A page measured at a narrow width after the low-vision agent's run (WCAG 1.4.10 Reflow). */
export interface ReflowCheck {
  url: string;
  widthPx: number;
  /** How much wider than the window the page is; 0 when it fits. */
  overflowPx: number;
  /** The element reaching furthest to the right, outside any scrolling box. */
  widest: string;
  /** Why the overflow may be allowed (e.g. it is a data table), or "". */
  exception: string;
}

export interface Session {
  agentId: string;
  personaName: string;
  goal: string;
  steps: Step[];
  outcome: "success" | "gave_up" | "budget_exhausted" | "error" | "not_invited" | "cancelled";
  outcomeNote: string;
  unitId?: string;
  role?: string;
  inclusion?: InclusionNeed;
  language?: string;
  device?: "phone";
  profile?: string;
  /** A tester's session, and of what. */
  tester?: Tester | "sweep";
  /** Tokens this session spent, and their cost when the model price is known. */
  usage?: { inputTokens: number; outputTokens: number; costUsd?: number };
  /** The low-vision agent's pages, measured again at 320 CSS pixels wide. */
  reflow?: ReflowCheck[];
  /** For an agent that gave up or ran out of steps: the goal's parts, and which it got done. */
  progress?: GoalPart[];
}

/** A part of an agent's goal, as a person would tick it off, and the step that finished it. */
export interface GoalPart {
  part: string;
  done: boolean;
  stepIndex?: number;
}

export type Severity = "blocker" | "major" | "minor";
export type Confidence = "high" | "medium" | "low";
export type FindingKind =
  | "http_error"
  | "page_error"
  | "console_error"
  | "a11y_unlabeled"
  | "stuck"
  | "slow_load"
  | "covered"
  | "keyboard"
  | "focus_obscured"
  | "reflow"
  | "language"
  | "zoom"
  | "hidden_focus"
  | "api_error"
  | "dead_control"
  | "live_link"
  | "broken_link"
  | "broken_image"
  | "missing_alt"
  | "pale_text"
  | "setting"
  | "open_page"
  | "reported";

export interface Finding {
  signature: string;
  kind: FindingKind;
  severity: Severity;
  title: string;
  detail: string;
  pagePath: string;
  hitBy: string[];
  visitors: number;
  confidence: Confidence;
  evidence: { agentId: string; stepIndex: number }[];
  /**
   * Why every occurrence of this failure is the test environment's doing: hosts it blocked at the
   * same moment, `missing key: <what the app said>` when the app reported a key the test
   * environment leaves out on purpose, and/or `made-up site: <host>` when the app couldn't reach
   * the website an agent invented for its company.
   */
  sandboxCause?: string[];
  /** WCAG 2.2 success criteria the finding relates to ("4.1.2"), for a person to check. */
  wcag?: string[];
  /** The control a screen-reader finding is about, so `debutly hear` can find it again. */
  control?: { role: string; name?: string; problem: "unnamed" | "described" | "unreached" | "placeholder" | "keyboard" };
}
