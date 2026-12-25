import type { Dialog, Locator, Page } from "playwright";
import { fillsOf, type Action, type ActionResult, type InteractiveElement, type Observation } from "../types";
import { OPEN_LAYER_SCRIPT } from "./observe";
import { sampleFiles, sampleFor, writeDocument, type SampleKind } from "./samples";

const DESTRUCTIVE = /\b(delete|remove|destroy|deactivate|close account|cancel (my )?(subscription|account))\b/i;

/**
 * A local development host, where an agent may test destructive actions such as Delete: localhost,
 * 127.0.0.1, [::1], or a name ending in .localhost or .test. A hosted site, even a staging one,
 * keeps the guard.
 */
export function isLocalTestHost(origin: string): boolean {
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost") || host.endsWith(".test");
}

// Agents never click anything named like this on a hosted app, whichever action would click it: a
// plain click, the button behind an upload, or a custom dropdown and the option chosen in it. On a
// local test app (isLocalTestHost) they may, so a delete flow can be tested.
class Refused extends Error {}
/**
 * Whether the page the agent is on right now is the local test app, not just the app's address: a
 * link can take the agent to another site, and a local app's origin says nothing about that page.
 * A page on another origin, or about:blank, keeps the guard.
 */
function onLocalTestApp(page: Page, origin: string): boolean {
  if (!isLocalTestHost(origin)) return false;
  try {
    return new URL(page.url()).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

function refuseDestructive(name: string, allowed: boolean): void {
  if (!allowed && DESTRUCTIVE.test(name)) throw new Refused(`destructive action refused: "${name}"`);
}
// Every name the control goes by: Debutly's reading, and the one the browser gives assistive
// technology, which is what the screen-reader agent sees (a button holding only an image whose alt
// says "Delete workspace" has no name in the first and that one in the second).
function refuseDestructiveControl(el: InteractiveElement, allowed: boolean): void {
  refuseDestructive(el.name, allowed);
  if (el.ax) refuseDestructive(el.ax.name, allowed);
}

export const COVERED = "another element covers it";
export const NOT_BY_KEYBOARD = "can't be reached with the keyboard";
const WAIT_MS = 3_000;
const OPTION = '[role="option"]';

export interface ExecuteOptions {
  /**
   * Keyboard only, as a screen-reader user works: a control is used by moving focus to it (as
   * Tab would) and pressing Enter or Space, so one that isn't in the tab order can't be used.
   * Items inside lists, menus, tab lists and radio groups are reached with arrow keys, not Tab;
   * those are still chosen as a mouse would.
   */
  keyboard?: boolean;
  /** Requests the page has sent since the action began: with none, a click that changed nothing is noted. */
  requests?: () => number;
}

export const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
/** Between two presses in a hurry: faster than most pages disable the button. */
const TWICE_MS = 80;

// Roles reached with arrow keys inside their list, menu, tab list or group, not with Tab.
const ARROW_KEY_ITEMS = new Set(["option", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "treeitem", "radio", "input:radio"]);
// What Space presses; Enter presses the rest. Text fields and selects are only focused.
const SPACE_KEY = new Set(["checkbox", "input:checkbox", "switch"]);
// Buttons take Enter and Space alike, so a keyboard user who gets nothing from Enter tries Space.
const BUTTON_ROLE = /^(button|input:(submit|button|reset|image))$/;
/** How long to watch for Enter's effect before trying Space. */
const ENTER_SETTLE_MS = 1_000;

/**
 * Presses Enter on the focused button; if nothing happened that a person would notice (the page
 * sent nothing, kept its address and looks exactly the same), presses Space, as a keyboard user
 * would. True when Space then did what Enter didn't: Twenty's set-up "Continue" ignores Enter and
 * goes on with Space, and a keyboard-only agent that knew only Enter gave up there twice
 * (2026-10-24). It goes by how the page looks, not its text, so a toggle whose change is only
 * visual is never pressed twice.
 */
async function pressEnterThenSpace(page: Page, id: number): Promise<boolean> {
  const look = () => page.screenshot({ animations: "disabled", timeout: 5_000 }).catch(() => undefined);
  const url = page.url();
  // The first key press on a page draws the focus ring; Shift, which presses nothing, draws it
  // first, or Enter would always seem to have changed the page.
  await page.keyboard.press("Shift");
  const before = await look();
  let sent = 0;
  const count = () => sent++;
  page.on("request", count);
  try {
    await page.keyboard.press("Enter");
    await page.waitForTimeout(ENTER_SETTLE_MS);
  } finally {
    page.off("request", count);
  }
  const afterEnter = sent || page.url() !== url || !before ? undefined : await look();
  if (!before || !afterEnter || !afterEnter.equals(before)) return false;
  // Space goes to whatever has focus: only to the button that was checked before Enter, never to
  // something Enter moved focus to unseen.
  const stillFocused = await page.evaluate((target) => document.activeElement?.getAttribute("data-debutly-id") === target, String(id));
  if (!stillFocused) return false;
  await page.keyboard.press("Space");
  await page.waitForTimeout(ENTER_SETTLE_MS);
  if (page.url() !== url) return true;
  const afterSpace = await look();
  return !!afterSpace && !afterSpace.equals(before);
}
const FOCUS_ONLY = /^(input:(text|email|password|number|search|tel|url|date|time|datetime-local|month|week)|textarea|select|combobox)$/;

// Is the focused element entirely hidden behind something else? Checks its middle and four points
// just inside its corners: WCAG 2.4.11 asks that focus is not entirely hidden. Returns what covers it.
const focusCoveredScript = (id: number) => `(() => {
  const el = document.querySelector('[data-debutly-id="${id}"]');
  if (!el) return null;
  // A dropdown's own open list may be drawn over it, by design (2026-11-01).
  if (el.getAttribute('aria-expanded') === 'true') return null;
  const r = el.getBoundingClientRect();
  const points = [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]].map(([fx, fy]) => [r.left + r.width * fx, r.top + r.height * fy]);
  let cover = null;
  for (const [x, y] of points) {
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
    const hit = document.elementFromPoint(x, y);
    if (!hit || hit === el || el.contains(hit) || hit.contains(el)) return null;
    cover = cover || hit;
  }
  if (!cover) return '${EDGE_OF_WINDOW}';
  const classes = typeof cover.className === 'string' ? cover.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2) : [];
  const text = (cover.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 50);
  return cover.tagName.toLowerCase() + (cover.id ? '#' + cover.id : '') + classes.map((c) => '.' + c).join('') + (text ? ' ("' + text + '")' : '');
})()`;

class NotByKeyboard extends Error {}
/** A control a person can't use at all right now, whatever they use: said as it is. */
class Unusable extends Error {}

/** Moves focus to the control as Tab would; refuses one that isn't in the tab order. Returns what hides it, if anything. */
async function focusByKeyboard(page: Page, locator: Locator, id: number): Promise<string | undefined> {
  const reach = await locator.evaluate(
    (node) => {
      const el = node as HTMLElement & { disabled?: boolean };
      if (el.disabled === true || el.getAttribute("aria-disabled") === "true") return "disabled";
      return el.tabIndex >= 0 && !el.closest("[inert]") ? "tabbable" : "untabbable";
    },
    undefined,
    { timeout: 5_000 },
  );
  // A disabled button can't take focus, so Enter went to whatever had it, and the agent was told
  // only that nothing changed; it pressed "Create account" again and gave up (2026-10-24). A mouse
  // click on it is told it is disabled; so is a key press.
  if (reach === "disabled") throw new Unusable(UNUSABLE.disabled);
  if (reach === "untabbable") throw new NotByKeyboard(`${NOT_BY_KEYBOARD}: it isn't in the tab order`);
  await locator.focus({ timeout: 5_000 });
  const hidden = (await page.evaluate(focusCoveredScript(id))) as string | null;
  // A page that scrolls smoothly brings the focused control into view a moment later: measured at
  // once, a Continue button in plain sight was reported hidden by the edge of the window.
  if (hidden !== EDGE_OF_WINDOW) return hidden ?? undefined;
  await page.waitForTimeout(SMOOTH_SCROLL_MS);
  return ((await page.evaluate(focusCoveredScript(id))) as string | null) ?? undefined;
}

const EDGE_OF_WINDOW = "the edge of the window";

// What the browser itself says when a submit finds a field invalid ("Please lengthen this text to
// 8 characters or more"): a person sees that bubble; it isn't in the page's text, so an agent with
// a 7-letter password saw nothing happen, and gave up saying sign-up was broken (2026-10-25).
// Listened for during each action; a string, like SCAN_SCRIPT.
const LISTEN_INVALID = `(() => {
  if (window.__debutlyInvalid) return;
  window.__debutlyInvalid = [];
  document.addEventListener('invalid', (e) => {
    const el = e.target;
    const label = (el.labels && el.labels[0] && el.labels[0].textContent) || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.name || 'a field';
    window.__debutlyInvalid.push('"' + label.replace(/\\s+/g, ' ').trim().slice(0, 60) + '": ' + el.validationMessage);
  }, true);
})()`;
const READ_INVALID = `(() => {
  const said = window.__debutlyInvalid || [];
  window.__debutlyInvalid = [];
  return [...new Set(said)].slice(0, 3);
})()`;
/** Long enough for a smooth scroll to finish. */
const SMOOTH_SCROLL_MS = 600;

/**
 * Whether a click on the control was taken by something open over the page, which a person uses
 * or closes first: a dialog, tour step, menu or dropdown list, or the backdrop that dims the page
 * behind one (an open dropdown can also make the page itself take every click outside it). Says
 * what is open, or "" when the cover is part of the page: a fixed bar, or an invisible layer over
 * everything, which a person can't see to close and so stays a finding.
 */
const OPEN_OVER_SCRIPT = (id: number) => `(() => {
  const el = document.querySelector('[data-debutly-id="${id}"]');
  if (!el) return '';
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1), Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1));
  const open = ${OPEN_LAYER_SCRIPT};
  if (!hit || hit === document.documentElement || hit === document.body) return open;
  if (hit.closest('[role="dialog"], [role="alertdialog"], dialog, [aria-modal="true"], [role="listbox"], [role="menu"]')) return open || 'something';
  const b = hit.getBoundingClientRect();
  const s = getComputedStyle(hit);
  const fills = (s.position === 'fixed' || s.position === 'absolute') && b.width >= innerWidth * 0.9 && b.height >= innerHeight * 0.9;
  const bg = s.backgroundColor;
  const alpha = bg === 'transparent' ? 0 : bg.startsWith('rgba') ? parseFloat(bg.slice(bg.lastIndexOf(',') + 1)) : 1;
  const dims = alpha > 0 || (s.backdropFilter && s.backdropFilter !== 'none');
  return fills && dims ? open || 'something (its backdrop dims the page)' : '';
})()`;

async function openOver(page: Page, id: number): Promise<string> {
  return ((await page.evaluate(OPEN_OVER_SCRIPT(id)).catch(() => "")) as string) || "";
}

// Playwright's timeout message hides the cause in its call log; say it the way a person would notice it.
export function describeFailure(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const covered = message.match(/(<[^\n]*?>)[^\n]*?(?: from [^\n]*? subtree)? intercepts pointer events/);
  if (covered) return `${COVERED}: ${covered[1].slice(0, 160)}`;
  if (/element is not enabled|element is disabled/.test(message)) return "the element is disabled";
  if (/element is not visible/.test(message)) return "the element is not visible";
  const waited = message.match(/^(?:(\w+)\.)?(\w+): Timeout (\d+)ms exceeded/);
  if (waited) return `${waited[1] === "page" ? "the page didn't finish loading" : "it didn't respond"} within ${Math.round(Number(waited[3]) / 1000)} seconds`;
  // "locator.fill: Error: …" names Playwright's method, which means nothing to a reader.
  return message.split("\n")[0].replace(/^(?:locator|page|elementHandle|frame|keyboard|mouse)\.\w+: (?:Error: )?/, "");
}

// When Playwright gives up waiting on an element it says only "Timeout exceeded", and an agent
// told that tries the same thing again. A person can see why: the field only opens for typing
// after its edit button, or the link is in a side menu that is shut. A string, like SCAN_SCRIPT.
const WHY_UNUSABLE_SCRIPT = (id: number) => `(() => {
  const el = document.querySelector('[data-debutly-id="${id}"]');
  if (!el) return 'gone';
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') return 'disabled';
  if ((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && el.readOnly) return 'readonly';
  const style = getComputedStyle(el);
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0 || style.visibility === 'hidden') return 'hidden';
  if (r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) return 'offscreen';
  return '';
})()`;

const UNUSABLE: Record<string, string> = {
  gone: "the element is no longer on the page",
  disabled: "the element is disabled",
  readonly: "the field is read-only, so it can't be typed in yet; there may be a button to edit it",
  hidden: "the element is not visible",
  offscreen: "it is off the screen, perhaps in a menu or panel that is closed; open that first",
};

async function explainTimeout(page: Page, id: number, err: unknown): Promise<string | undefined> {
  if (!/Timeout \d+ms exceeded/.test(err instanceof Error ? err.message : String(err))) return undefined;
  const why = (await page.evaluate(WHY_UNUSABLE_SCRIPT(id)).catch(() => "")) as string;
  return UNUSABLE[why];
}

// Playwright clicks an element's centre; a person clicks whatever part of it they can see.
/**
 * Clickable text is clicked on its text, the last piece of it, as a person clicks a field's value:
 * an app can put the pointer over a whole field row, label and value, and open the field only from
 * the value. Clicked in the row's middle, Twenty's job title did nothing, seven times (2026-11-04).
 */
const TEXT_PART_SCRIPT = (id: number) => `(() => {
  for (const n of document.querySelectorAll('[data-debutly-part]')) n.removeAttribute('data-debutly-part');
  const el = document.querySelector('[data-debutly-id="${id}"]');
  if (!el) return;
  let part = el;
  for (const n of el.querySelectorAll('*')) {
    const own = Array.from(n.childNodes).some((c) => c.nodeType === 3 && c.textContent.trim());
    const r = n.getBoundingClientRect();
    if (own && r.width > 0 && r.height > 0) part = n;
  }
  part.setAttribute('data-debutly-part', '');
})()`;

async function textPartOf(page: Page, id: number): Promise<Locator> {
  await page.evaluate(TEXT_PART_SCRIPT(id));
  return page.locator("[data-debutly-part]");
}

async function clickVisiblePart(page: Page, id: number): Promise<boolean> {
  const locator = page.locator(`[data-debutly-id="${id}"]`);
  await locator.scrollIntoViewIfNeeded({ timeout: 2_000 }).catch(() => {});
  const box = await locator.boundingBox();
  if (!box) return false;
  for (const fy of [0.5, 0.25, 0.75]) {
    for (const fx of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const x = box.x + box.width * fx;
      const y = box.y + box.height * fy;
      const reachable = await page.evaluate(
        ([px, py, target]) => {
          const hit = document.elementFromPoint(px, py);
          const el = document.querySelector(`[data-debutly-id="${target}"]`);
          return !!(hit && el && (hit === el || el.contains(hit)));
        },
        [x, y, id] as const,
      );
      if (reachable) {
        await page.mouse.click(x, y);
        return true;
      }
    }
  }
  return false;
}

// A native select's list is drawn outside the page, where arrow keys move a highlight the agent
// can't see: choose the option by its label, as a person picks what they read.
async function choose(select: Locator, text: string, allowed: boolean): Promise<void> {
  const labels = await select.evaluate((el) => Array.from((el as HTMLSelectElement).options, (o) => o.label));
  const label = labels[matchOption(labels, text)];
  refuseDestructive(label, allowed);
  await select.selectOption({ label }, { timeout: 5_000 });
}

/** The option a person would pick for `text`: the one it names, else the first containing it. */
function matchOption(labels: string[], text: string): number {
  const want = text.trim().toLowerCase();
  let i = labels.findIndex((l) => l.trim().toLowerCase() === want);
  if (i === -1) i = labels.findIndex((l) => l.toLowerCase().includes(want));
  if (i === -1) throw new Error(`no option "${text}"; the options are ${labels.map((l) => `"${l}"`).join(", ")}`);
  return i;
}

/** The options of the dropdown that is open now: each visible role="option", with its position. */
async function openOptions(page: Page): Promise<{ label: string; nth: number }[]> {
  const all = await page.locator(OPTION).evaluateAll((els) =>
    els.map((el) => ({
      label: (el.textContent ?? "").replace(/\s+/g, " ").trim(),
      visible: typeof el.checkVisibility === "function" ? el.checkVisibility() : (el as HTMLElement).offsetParent !== null,
    })),
  );
  return all.flatMap((o, nth) => (o.visible ? [{ label: o.label, nth }] : []));
}

// A custom dropdown (a button or div with role="combobox", as Radix and shadcn build them) takes
// no typing: a person opens it and clicks the option they read. Agents typed into them and got
// "Element is not an <input>" again and again, until the report called the page stuck.
async function pick(page: Page, trigger: Locator, text: string, allowed: boolean): Promise<void> {
  const appear = () => page.locator(OPTION).first().waitFor({ state: "visible", timeout: 2_000 }).catch(() => {});
  if (!(await openOptions(page)).length) {
    await trigger.click({ timeout: 5_000 });
    await appear();
  }
  // Some open on a key rather than a click.
  if (!(await openOptions(page)).length) {
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await appear();
  }
  const options = await openOptions(page);
  if (!options.length) throw new Error("the dropdown shows no options");
  let chosen: { label: string; nth: number };
  try {
    chosen = options[matchOption(options.map((o) => o.label), text)];
    refuseDestructive(chosen.label, allowed);
  } catch (err) {
    await page.keyboard.press("Escape"); // leave it closed, as a person who found nothing would
    throw err;
  }
  await page.locator(OPTION).nth(chosen.nth).click({ timeout: 5_000 });
}

// A key can click too:
// - Enter activates the focused button or link, or the option a combobox highlights
//   (aria-activedescendant);
// - Enter in a form field submits its form through the form's default button, which may sit
//   outside the form (form="…"), or with no button through the form itself;
// - Space presses the focused button, or ticks the focused box;
// - an arrow key moves a focused native select to the next option.
// Each thing the key would set off is listed with every name it goes by (aria-label, the elements
// aria-labelledby points at, labels, text, value, title) and its data-debutly-id, so the check also
// sees the name agents see. With nothing interactive focused there is nothing: the page's own text
// is not a button. A string, like SCAN_SCRIPT: tsx injects helpers into functions the page lacks.
const keyTargetsScript = (key: string) => `(() => {
  const key = ${JSON.stringify(key)};
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return [];
  const targets = [];
  const add = (e) => {
    if (!e) return;
    const names = [e.getAttribute('aria-label'), e.getAttribute('title')];
    for (const ref of (e.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean)) {
      const r = document.getElementById(ref);
      if (r) names.push(r.textContent);
    }
    if (e.labels) for (const l of e.labels) names.push(l.textContent);
    if (e.tagName === 'INPUT' || e.tagName === 'BUTTON') names.push(e.value);
    if (e.tagName === 'INPUT' && e.type === 'image') names.push(e.getAttribute('alt'));
    if (e.tagName !== 'INPUT') names.push(e.innerText);
    targets.push({ id: e.getAttribute('data-debutly-id'), names: names.filter((n) => n && n.trim()) });
  };
  if (key === 'Enter') {
    const active = el.getAttribute('aria-activedescendant');
    if (active) add(document.getElementById(active));
    const field = el.tagName === 'INPUT' && !['submit', 'button', 'reset', 'image'].includes(el.type);
    if (field && el.form) {
      const button = Array.from(el.form.elements).find((e) =>
        (e.tagName === 'BUTTON' && e.type === 'submit') || (e.tagName === 'INPUT' && (e.type === 'submit' || e.type === 'image')));
      if (button) add(button);
      else targets.push({ id: null, names: [el.form.getAttribute('aria-label'), el.form.getAttribute('name'), el.form.getAttribute('action')].filter((n) => n && n.trim()) });
    } else if (!field && el.matches('a, button, input, summary, [role="button"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="tab"]')) {
      add(el);
    }
  }
  if (key === 'Space' && el.matches('button, summary, input[type="checkbox"], input[type="radio"], input[type="submit"], input[type="button"], input[type="reset"], input[type="image"], [role="button"], [role="checkbox"], [role="switch"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="tab"]')) {
    add(el);
  }
  if ((key === 'ArrowDown' || key === 'ArrowUp') && el.tagName === 'SELECT') {
    const next = el.options[el.selectedIndex + (key === 'ArrowDown' ? 1 : -1)];
    if (next) targets.push({ id: null, names: [next.label] });
  }
  return targets;
})()`;

async function namesAKeyWouldActivate(page: Page, key: string, obs: Observation): Promise<string[]> {
  const targets = (await page.evaluate(keyTargetsScript(key))) as { id: string | null; names: string[] }[];
  return targets.flatMap((t) => [...t.names, ...obs.elements.filter((e) => t.id !== null && String(e.id) === t.id).flatMap((e) => [e.name, e.ax?.name ?? ""])]);
}

// Attach a sample file, as a person picks one from their computer. A visible file field takes it
// directly; an upload button, label or drop zone opens the file picker, which is answered.
// Without this an agent asked for a photo (an Instagram post needs one) could only give up.
async function upload(page: Page, target: Locator, isFileField: boolean, wanted?: SampleKind, text?: string): Promise<void> {
  const files = await sampleFiles();
  const fileFor = async (accept: string | null) => {
    const kind = wanted ?? (text?.trim() && !accept ? "document" : sampleFor(accept));
    return kind === "document" && text?.trim() ? writeDocument(text, page.context().browser()) : files[kind];
  };
  if (isFileField) {
    await target.setInputFiles(await fileFor(await target.getAttribute("accept")), { timeout: 5_000 });
    return;
  }
  const chooser = page.waitForEvent("filechooser", { timeout: 5_000 }).catch(() => null);
  await target.click({ timeout: 5_000 });
  const picker = await chooser;
  if (!picker) throw new Error("clicking it opened no file picker");
  await picker.setFiles(await fileFor(await picker.element().getAttribute("accept")));
}

/** Long enough for a menu to open or a message to show, after which a button is taken to have done nothing. */
const NOTHING_MS = 700;
/** The browser tells of a scroll a frame or two after it. */
const SCROLLED_MS = 50;

// Whether anything at all about the page changed: its elements (those in open shadow roots too), the
// words in sight (a menu can open by style alone), what fields hold and what has focus; or it did
// something its elements don't show: it scrolled a box, played, printed, copied, opened a picker or
// a popover. Not how it looks: two pictures of an unchanged page can differ in a pixel nobody sees.
const ROOTS = `(function roots(r) { return [r, ...[...r.querySelectorAll('*')].flatMap((e) => (e.shadowRoot ? roots(e.shadowRoot) : []))]; })(document)`;
const PAGE_STATE = `[document.body ? document.body.innerText : '', ...${ROOTS}.flatMap((r) => [...r.querySelectorAll('input, textarea, select')].map((e) => e.value + e.checked))].join('|')`;
const FOCUS = `(document.activeElement === document.body || !document.activeElement ? '' : document.activeElement.tagName + (document.activeElement.id || ''))`;
const TELLING_EVENTS = "scroll play pause seeking ratechange volumechange toggle fullscreenchange copy";
/** By the interface that has them. Those that ask the person's leave count too: the test browser refuses without a word. */
const TELLING_CALLS = {
  Window: "scroll scrollTo scrollBy print open showOpenFilePicker showSaveFilePicker",
  HTMLInputElement: "showPicker",
  HTMLSelectElement: "showPicker",
  HTMLMediaElement: "play",
  AudioScheduledSourceNode: "start",
  SpeechSynthesis: "speak",
  Element: "scroll scrollTo scrollBy scrollIntoView animate requestFullscreen",
  Document: "execCommand",
  Clipboard: "write writeText",
  Navigator: "share",
  Notification: "requestPermission",
  Geolocation: "getCurrentPosition watchPosition",
  MediaDevices: "getUserMedia getDisplayMedia",
  CredentialsContainer: "get create",
  HTMLVideoElement: "requestPictureInPicture",
  PaymentRequest: "show",
  WebSocket: "send",
};
const WATCH_CHANGES = `(() => {
  if (window.__debutlyWatch) window.__debutlyWatch.stop();
  const w = { changes: 0, state: ${PAGE_STATE}, focus: ${FOCUS} };
  const note = () => { w.changes++; };
  const seen = new MutationObserver(note);
  const undo = [() => seen.disconnect()];
  for (const root of ${ROOTS}) {
    seen.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    for (const type of '${TELLING_EVENTS}'.split(' ')) {
      root.addEventListener(type, note, true);
      undo.push(() => root.removeEventListener(type, note, true));
    }
  }
  for (const [name, calls] of Object.entries(${JSON.stringify(TELLING_CALLS)})) {
    const kind = name === 'Window' ? window : window[name];
    for (const call of calls.split(' ')) {
      const owner = kind && (call in kind ? kind : kind.prototype);
      const own = owner && owner[call];
      if (typeof own !== 'function') continue;
      owner[call] = function (...args) { note(); return own.apply(this, args); };
      undo.push(() => { owner[call] = own; });
    }
  }
  w.stop = () => undo.forEach((f) => f());
  window.__debutlyWatch = w;
})()`;
const nothingChanged = (id: number) => `(() => {
  const w = window.__debutlyWatch;
  if (!w) return false;
  w.stop();
  delete window.__debutlyWatch;
  const pressed = document.querySelector('[data-debutly-id="${id}"]');
  // Pressing the tab or filter that is already on rightly does nothing.
  if (pressed && pressed.matches('[aria-pressed="true"], [aria-selected="true"], [aria-checked="true"], [aria-current]')) return false;
  // What a canvas or a frame shows can't be read from here. A small frame pinned to the screen, away
  // from the button, is a chat launcher or a captcha's badge.
  const badge = (e) => {
    let box = e.tagName === 'IFRAME' && e.clientHeight <= 100 ? e : null;
    while (box && getComputedStyle(box).position !== 'fixed') box = box.parentElement;
    return box && !box.contains(pressed);
  };
  if (${ROOTS}.some((r) => [...r.querySelectorAll('canvas, iframe')].some((e) => e.clientWidth > 1 && e.clientHeight > 1 && e.checkVisibility({ visibilityProperty: true }) && !badge(e)))) return false;
  // The pressed button takes focus itself, which is no answer.
  const el = document.activeElement;
  const moved = el && el !== document.body && el.tagName !== 'BUTTON' && el.getAttribute('role') !== 'button' && w.focus !== ${FOCUS};
  return w.changes === 0 && !moved && ${PAGE_STATE} === w.state;
})()`;

/**
 * What a press can set off outside the page's own content, where nothingChanged doesn't look: a
 * file picker, a dialog, a download, another tab. A new tab is known by its first request too: the
 * tab itself comes only once its page starts arriving.
 */
function watchOutside(page: Page): { seen: () => boolean; stop: () => void } {
  let seen = false;
  const note = () => void (seen = true);
  // A dialog someone listens for stays open until it is answered: OK, as SignalCollector answers it.
  const onDialog = (dialog: Dialog) => {
    seen = true;
    dialog.accept().catch(() => {}); // SignalCollector was first
  };
  const context = page.context();
  page.on("filechooser", note).on("download", note).on("dialog", onDialog);
  context.on("page", note).on("request", note);
  return {
    seen: () => seen,
    stop: () => {
      page.off("filechooser", note).off("download", note).off("dialog", onDialog);
      context.off("page", note).off("request", note);
    },
  };
}

/** Fills a form in field by field, and stops at the first that won't take it. */
async function fillAll(page: Page, action: Extract<Action, { type: "fill" }>, obs: Observation, origin: string, allowUrl: (href: string) => boolean, opts: ExecuteOptions): Promise<ActionResult> {
  const all: ActionResult = {};
  const fills = fillsOf(action);
  for (const [i, { id, text }] of fills.entries()) {
    const { error, blocked, ...rest } = await execute(page, { type: "fill", id, text }, obs, origin, allowUrl, opts);
    Object.assign(all, rest);
    const failed = error ?? blocked;
    if (failed === undefined) continue;
    const name = obs.elements.find((e) => e.id === id)?.name;
    const left = fills.length - i - 1;
    return { ...all, [error === undefined ? "blocked" : "error"]: `${name ? `"${name}": ` : ""}${failed}${left ? ` (${left} more field${left === 1 ? "" : "s"} not filled in)` : ""}` };
  }
  return all;
}

export async function execute(
  page: Page,
  action: Action,
  obs: Observation,
  origin: string,
  // Links the agent received by email (e.g. a magic link to the auth server) may leave the app's origin.
  allowUrl: (href: string) => boolean = () => false,
  opts: ExecuteOptions = {},
): Promise<ActionResult> {
  if (action.type === "fill" && action.more?.length) return fillAll(page, action, obs, origin, allowUrl, opts);
  const result: ActionResult = {};
  const allowed = onLocalTestApp(page, origin);
  await page.evaluate(LISTEN_INVALID).catch(() => {});
  let outside: ReturnType<typeof watchOutside> | undefined;
  try {
    switch (action.type) {
      case "click":
      case "fill": {
        const el = obs.elements.find((e) => e.id === action.id);
        if (!el) return { error: `no element with id ${action.id}` };
        const customDropdown = el.tag !== "select" && el.role === "combobox" && el.tag !== "input" && el.tag !== "textarea";
        if (action.type === "click" || customDropdown) refuseDestructiveControl(el, allowed);
        const locator = page.locator(`[data-debutly-id="${action.id}"]`);
        const byKeyboard = opts.keyboard && !ARROW_KEY_ITEMS.has(el.role);
        if (byKeyboard) result.focusObscured = await focusByKeyboard(page, locator, action.id);
        if (action.type === "click" && byKeyboard) {
          if (SPACE_KEY.has(el.role)) await page.keyboard.press("Space");
          else if (BUTTON_ROLE.test(el.role)) {
            if (await pressEnterThenSpace(page, action.id)) result.enterIgnored = true;
          } else if (!FOCUS_ONLY.test(el.role)) await page.keyboard.press("Enter");
        } else if (action.type === "click") {
          const plain = opts.requests && !action.twice && BUTTON_ROLE.test(el.role) && !el.disabled;
          const before = page.url();
          if (plain) {
            // Scrolling to the button is the click's doing, not the button's.
            await locator.scrollIntoViewIfNeeded({ timeout: 1_000 }).catch(() => {});
            await page.waitForTimeout(SCROLLED_MS);
            await page.evaluate(WATCH_CHANGES).catch(() => {});
          }
          if (plain) outside = watchOutside(page);
          try {
            // Not waiting here for a page it asks for: one slower than 5 s made the click itself
            // "fail". The loop waits for the page, and times it.
            await (el.role === "clickable" ? await textPartOf(page, action.id) : locator).click({ timeout: 5_000, noWaitAfter: true });
          } catch (err) {
            if (!describeFailure(err).startsWith(COVERED) || !(await clickVisiblePart(page, action.id))) {
              // Something open over the page took the click: the agent is told what to do, as a
              // person sees it, and it is no defect of the page behind.
              const open = describeFailure(err).startsWith(COVERED) ? await openOver(page, action.id) : "";
              if (open) throw new Unusable(`${open} is open over the page and takes the click: finish it, choose from it or close it (Escape, or its close button) first`);
              throw err;
            }
          }
          if (action.twice) {
            await page.waitForTimeout(TWICE_MS);
            // Where it was, if it is still there: a button that went away, or was disabled, did its job.
            await locator.click({ timeout: 500, noWaitAfter: true }).catch(() => {});
          }
          if (outside) {
            await page.waitForTimeout(NOTHING_MS);
            const still = (await page.evaluate(nothingChanged(action.id)).catch(() => false)) as boolean;
            if (still && !outside.seen() && !opts.requests!() && page.url() === before) result.noEffect = true;
          }
        } else if (el.tag === "select") await choose(locator, action.text, allowed);
        else if (customDropdown) await pick(page, locator, action.text, allowed);
        else await locator.fill(action.text, { timeout: 5_000 });
        break;
      }
      case "upload": {
        const el = obs.elements.find((e) => e.id === action.id);
        if (!el) return { error: `no element with id ${action.id}` };
        if (el.role !== "input:file") refuseDestructiveControl(el, allowed);
        const target = page.locator(`[data-debutly-id="${action.id}"]`);
        // A drop zone or label a keyboard can't reach can't open the file picker for a keyboard user.
        if (opts.keyboard && el.role !== "input:file") result.focusObscured = await focusByKeyboard(page, target, action.id);
        await upload(page, target, el.role === "input:file", action.file, action.text);
        break;
      }
      case "goto": {
        const target = new URL(action.path, origin);
        if (target.origin !== new URL(origin).origin && !allowUrl(target.href)) {
          return { blocked: `off-origin navigation refused: ${target.href}` };
        }
        await page.goto(target.href, { waitUntil: "domcontentloaded" });
        break;
      }
      case "back":
        // A page that came from the browser's memory answers null, as does having nowhere to go back to.
        await page.goBack({ waitUntil: "domcontentloaded" });
        break;
      case "reload":
        await page.reload({ waitUntil: "domcontentloaded" });
        break;
      case "screen":
        await page.setViewportSize(action.size === "phone" ? PHONE : DESKTOP);
        break;
      case "press":
        for (const name of await namesAKeyWouldActivate(page, action.key, obs)) refuseDestructive(name, allowed);
        await page.keyboard.press(action.key);
        break;
      case "wait":
        // A few seconds more than the settle before every look (runSession) already gives.
        await page.waitForTimeout(WAIT_MS);
        break;
      case "done":
      case "check_email":
        return {};
    }
    await page.waitForLoadState("domcontentloaded");
    // Let async handlers (fetch after submit, deferred errors) surface their signals.
    await page.waitForTimeout(300);
    const invalid = ((await page.evaluate(READ_INVALID).catch(() => [])) as string[]) ?? [];
    if (invalid.length) {
      result.invalid = invalid;
      delete result.noEffect; // the browser's own bubble answered the press
    }
    return result;
  } catch (err) {
    if (err instanceof Refused) return { blocked: err.message };
    if (err instanceof NotByKeyboard || err instanceof Unusable) return { error: err.message };
    const why = "id" in action ? await explainTimeout(page, action.id, err) : undefined;
    return { error: why ?? describeFailure(err), ...(result.focusObscured ? { focusObscured: result.focusObscured } : {}) };
  } finally {
    outside?.stop();
  }
}
