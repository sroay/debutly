import type { Browser, BrowserContext, Page, Response } from "playwright";
import { pageKind } from "../agent/progress";
import type { ArtifactStore } from "../artifacts/store";
import { PHONE } from "../browser/execute";
import { observe } from "../browser/observe";
import { atSize, overflow } from "../browser/reflow";
import { settle } from "../browser/settle";
import { SignalCollector } from "../browser/signals";
import type { BrowserState } from "../persona/inclusion";
import type { InteractiveElement, Observation, Persona, Session, Step } from "../types";
import { checksOf, isSessionCookie, pageFacts, saysNotFound, settingChecks, showsTheSame, type Check } from "./checks";
import { coveredControl } from "./covered";
import { ONE_USE, onlyShows } from "./links";

const MAX_PAGES = 40;
/** Of those, how many as a stranger when there is a session to go in with: a site's articles used up all 40. */
const MAX_PUBLIC = 20;
/** Pages of one kind (/clients/1, /clients/2) opened: the rest look the same. */
const PER_KIND = 2;
/** After this many pages in one folder (/jobs/java-developer-berlin, /jobs/cook-in-hamburg), other pages go first. */
const PER_FOLDER = 5;
const MAX_PRIVATE = 15;
const LOAD_MS = 30_000;
const SCREENSHOT_MS = 15_000;
/** Refused, or asked too fast: says nothing against the link that led there, as long as nobody is signed in. */
const TURNED_AWAY = new Set([401, 403, 429]);

export interface SweepOptions {
  browser: Browser;
  origin: string;
  persona: Persona;
  artifacts?: ArtifactStore;
  /** What the run's agents did, for the pages they found and what they saw there. */
  sessions?: Session[];
  /** A signed-in agent's cookies and storage. */
  state?: BrowserState;
  /** Whose they are: signed in, only addresses this agent had open are opened, as others' records aren't its to see. */
  stateOf?: string;
  shouldStop?: () => Promise<boolean> | boolean;
  onStep?: (step: Step) => Promise<void> | void;
}

interface Target {
  path: string;
  /** The page and words of the link that led here; without one, it is an address an agent had open. */
  from?: { path: string; text: string };
}

const pathOf = (url: string) => (URL.canParse(url) ? new URL(url).pathname : url);
const folderOf = (path: string) => path.replace(/\/$/, "").split("/").slice(0, -1).join("/");

/** The links within the app on a page, and whether following each only shows a page. */
const linksOf = (o: Observation) =>
  o.elements.flatMap((e) => (e.href?.startsWith("/") ? [{ to: e.href.split(/[?#]/)[0], text: e.name || e.ax?.name || "", shows: onlyShows(e.href, e.name, e.ax?.name, e.icon) }] : []));

/** Addresses on the app that agents had open, with what they saw there last. */
export function pagesSeen(sessions: Session[], origin: string): Map<string, string> {
  const seen = new Map<string, string>();
  for (const s of sessions) {
    for (const { observation: o } of s.steps) {
      if (!URL.canParse(o.url) || new URL(o.url).origin !== origin || ONE_USE.test(o.url)) continue;
      seen.set(new URL(o.url).pathname, o.text);
    }
  }
  return seen;
}

/** Shorter ones ("yes", "20") are on many pages. */
const TELLING_CHARS = 5;
/** What an agent put in that is its own: a name, an address, a sentence. Not what it searched for, nor one common word. */
const isOwn = (text: string, field: InteractiveElement | undefined) =>
  text.trim().length >= TELLING_CHARS && /@|\S\s+\S/.test(text.trim()) && !(field && /search|find|filter|keyword/i.test(`${field.role} ${field.name}`));

/**
 * Why a page belongs to those who have signed in, or undefined when nothing says so. Coming to it
 * only as an agent doesn't: "check your email" comes before signing in, and was reported as open to
 * strangers (2026-12-25). It is private when agents only came to it after a page that turned a
 * stranger away, or when it shows a stranger what an agent put in there (or anywhere, in an app
 * that turns nobody away).
 */
export function whyPrivate(path: string, shown: string, refused: ReadonlySet<string>, sessions: Session[], origin: string): string | undefined {
  const isRefused = (url: string) => URL.canParse(url) && new URL(url).origin === origin && refused.has(new URL(url).pathname);
  const own = sessions.flatMap(({ steps }) => {
    const inside = refused.size ? steps.findIndex((s) => isRefused(s.observation.url)) : 0;
    return steps.flatMap(({ action, observation }, i) => (action.type === "fill" && inside >= 0 && i >= inside && isOwn(action.text, observation.elements.find((e) => e.id === action.id)) ? [action.text.trim()] : []));
  });
  if (own.some((t) => shown.includes(t))) return "It shows a stranger what an agent had typed in";
  const visits = sessions.flatMap(({ steps }) => {
    const first = steps.findIndex((s) => URL.canParse(s.observation.url) && new URL(s.observation.url).origin === origin && pathOf(s.observation.url) === path);
    return first < 0 ? [] : [steps.slice(0, first).some((s) => isRefused(s.observation.url))];
  });
  return visits.length > 0 && visits.every(Boolean) ? "Agents came to this page only after signing in" : undefined;
}

/**
 * Opens every page it can find and measures it, with no model: first as a stranger, then the pages
 * a stranger was never shown, still as one, and at last with a signed-in agent's session. It reads
 * as one more agent's session, a page a step, so findings, reports and the dashboard take it as
 * they are.
 */
export async function runSweep(o: SweepOptions): Promise<Session> {
  const steps: Step[] = [];
  /** Checks made once for the whole site, or once a page. */
  const made = new Set<string>();
  /** Pages a stranger got to by links, with what they said. */
  const publicPages = new Map<string, string>();
  /** The kinds of page those are, and every kind they link to, opened or not. */
  const publicKinds = new Set<string>();
  /** Pages that sent a stranger elsewhere, or answered that they may not see them. */
  const refused = new Set<string>();
  /** Links that turned a stranger away: to be tried again signed in. */
  const retry: Target[] = [];
  /** Linked, but not opened for want of room. */
  const left = new Set<string>();
  const count = { out: 0, in: 0 };
  let stopped = false;
  let signedOutEarly = false;

  const record = async (page: Page, observation: Observation, signals: SignalCollector, at: { signedIn: boolean; reasoning: string; checks: Check[]; linked: boolean; turnedAway?: boolean }) => {
    const index = steps.length;
    let screenshotPath: string | undefined;
    if (o.artifacts) {
      const format = o.artifacts.screenshotFormat;
      const name = `${o.persona.id}-${String(index).padStart(3, "0")}`;
      screenshotPath = await page
        .screenshot({ ...(format ?? {}), timeout: SCREENSHOT_MS })
        .then((shot) => (format ? o.artifacts!.put(`${name}.jpg`, shot, "image/jpeg") : o.artifacts!.put(`${name}.png`, shot, "image/png")))
        .catch(() => undefined);
    }
    await signals.settle();
    const load = signals.load;
    const path = pathOf(observation.url);
    // Checks replace the browser's own "HTTP 404" for the same page.
    const fresh = at.checks.filter((c) => !made.has(`${c.check}:${c.subject}`));
    for (const c of fresh) made.add(`${c.check}:${c.subject}`);
    const answered = at.turnedAway || at.checks.some((c) => c.check === "broken_link" && path === c.subject);
    const own = signals.drain().filter((s) => !(answered && s.kind === "http_error" && pathOf(s.requestUrl) === path));
    const step: Step = { index, observation, action: { type: "goto", path }, reasoning: at.reasoning, signals: [...own, ...fresh], ...(at.linked ? {} : { guessedUrl: true }), ...(screenshotPath ? { screenshotPath } : {}), ...(load ? { load } : {}) };
    steps.push(step);
    count[at.signedIn ? "in" : "out"]++;
    await o.onStep?.(step);
  };

  const open = async (page: Page, path: string): Promise<{ response: Response | null } | undefined> => {
    try {
      return { response: await page.goto(new URL(path, o.origin).href, { waitUntil: "domcontentloaded", timeout: LOAD_MS }) };
    } catch {
      return undefined; // a file, or a page that never came: its slow_load says so
    }
  };

  /** Checks of a page as it looks on a phone. */
  const phoneChecks = async (page: Page, path: string): Promise<Check[]> => {
    const seen = await atSize(page, PHONE, async () => ({ wide: await overflow(page), covered: await coveredControl(page).catch(() => null) }));
    const checks: Check[] = [];
    if (seen && seen.wide.overflowPx > 8 && !seen.wide.exception) {
      checks.push({ kind: "check", check: "phone_width", url: page.url(), subject: path, title: `${path} is too wide for a phone`, detail: `On a phone (${PHONE.width} pixels wide) the page is ${seen.wide.overflowPx} px wider than the screen, so people have to push it sideways to read or press what sticks out.${seen.wide.widest ? ` Widest: ${seen.wide.widest}.` : ""}` });
    }
    if (seen?.covered) {
      const { name, what, by } = seen.covered;
      checks.push({
        kind: "check", check: "covered", url: page.url(), subject: path, severity: "major",
        title: `${name ? `"${name}"` : `A ${what}`} on ${path} is hidden behind another bar on a phone`,
        detail: `On a phone (${PHONE.width} by ${PHONE.height} pixels) a part of the page that stays in place${by ? ` ("${by}")` : ""} lies over this ${what} however far people scroll, so they can't press it. Leave room for that part at the end of the page, or move one of the two.`,
      });
    }
    return checks;
  };

  /** Opens pages and the pages they link to, up to a number of them; false when it found itself signed out. */
  const walk = async (context: BrowserContext, starts: Target[], limit: number, signedIn: boolean): Promise<boolean> => {
    const page = await context.newPage();
    const signals = new SignalCollector(page);
    signals.timePages(false);
    const queue = [...starts];
    const queued = new Map(queue.map((t) => [t.path, t]));
    const here = new Map<string, number>();
    const folders = new Map<string, number>();
    const sessionCookies = async () => (await context.cookies(o.origin)).map((c) => c.name).filter(isSessionCookie);
    const held = signedIn ? await sessionCookies() : [];
    /** A page strangers are turned away from that opened: as long as it does, the session is good. */
    let proof: string | undefined;
    let opened = 0;
    let signedOut = false;
    while (queue.length) {
      if (await o.shouldStop?.()) {
        stopped = true;
        break;
      }
      const roomy = queue.findIndex((t) => (folders.get(folderOf(t.path)) ?? 0) < PER_FOLDER);
      const target = queue.splice(Math.max(roomy, 0), 1)[0];
      const kind = pageKind(target.path);
      if ((here.get(kind) ?? 0) >= PER_KIND || (signedIn && publicPages.has(target.path) && target.path !== starts[0].path)) continue;
      if (opened >= limit) {
        left.add(target.path);
        continue;
      }
      here.set(kind, (here.get(kind) ?? 0) + 1);
      const folder = folderOf(target.path);
      if (folder) folders.set(folder, (folders.get(folder) ?? 0) + 1); // /about and /pricing share none
      signals.mark();
      const response = (await open(page, target.path))?.response;
      await signals.answers(o.shouldStop);
      await settle(page);
      const status = response?.status() ?? 0;
      const path = pathOf(page.url());
      const turnedAway = TURNED_AWAY.has(status);
      const elsewhere = !!response && path !== target.path;
      if (signedIn) {
        const now = held.length ? await sessionCookies() : [];
        const cookiesGone = held.length > 0 && !held.some((name) => now.includes(name));
        if (cookiesGone || (proof && (turnedAway || elsewhere) && !(await stillOpens(context, proof)))) {
          signals.drain();
          signedOut = true;
          break;
        }
        if (response && status < 400 && !elsewhere && refused.has(path)) proof ??= path;
      }
      if (!URL.canParse(page.url()) || new URL(page.url()).origin !== o.origin) {
        signals.drain();
        continue;
      }
      let observation: Observation;
      let facts;
      try {
        observation = await observe(page);
        facts = await pageFacts(page);
      } catch {
        continue; // it moved on while it was being read
      }
      const checks: Check[] = [];
      const missing = status === 404 || status === 410 || (status < 400 && saysNotFound(observation.title, facts));
      // A link that turns people away is only broken for someone known to be signed in.
      const expected = turnedAway && !(proof && status !== 429);
      if (target.from && !expected && (missing || status >= 400)) {
        checks.push({
          kind: "check", check: "broken_link", url: new URL(target.from.path, o.origin).href, subject: target.path,
          title: `The link "${target.from.text || target.path}" on ${target.from.path} leads to ${missing ? "a page that doesn't exist" : `an error (HTTP ${status})`}`,
          detail: `It goes to ${target.path}, which ${status >= 400 ? `answers HTTP ${status}` : "says it wasn't found"}.`,
        });
      }
      if (!missing && status < 400) {
        checks.push(...checksOf(facts, page.url(), path), ...(await phoneChecks(page, path)));
        if (steps.length === 0 && response) checks.push(...settingChecks({ url: page.url(), headers: await response.allHeaders().catch(() => ({})), cookies: [], missingPage: await missingPage(context) }));
      }
      const links = linksOf(observation);
      if (!signedIn) {
        if (turnedAway) retry.push(target);
        else publicPages.set(path, observation.text);
        if (elsewhere || (turnedAway && status !== 429)) refused.add(target.path);
        if (!turnedAway) for (const to of [path, ...links.map((l) => l.to)]) publicKinds.add(pageKind(to));
      }
      opened++;
      left.delete(target.path);
      await record(page, observation, signals, { signedIn, reasoning: signedIn ? "Page check, signed in." : "Page check, signed out.", checks, linked: !!target.from || target.path === "/", turnedAway: expected });
      if (missing || status >= 400) continue;
      for (const { to, text, shows } of links) {
        if (!shows) continue;
        const from = { path, text };
        const waiting = queued.get(to);
        if (waiting) waiting.from ??= from;
        else {
          const next = { path: to, from };
          queued.set(to, next);
          queue.push(next);
        }
      }
    }
    if (signedOut) for (const t of queue) left.add(t.path);
    await page.close();
    return !signedOut;
  };

  /** Whether a page still comes up at its own address, looked at beside the one being checked. */
  const stillOpens = async (context: BrowserContext, path: string) => {
    const page = await context.newPage();
    try {
      const opened = await open(page, path);
      await settle(page);
      return (opened?.response?.status() ?? 0) < 400 && pathOf(page.url()) === path;
    } finally {
      await page.close();
    }
  };

  const missingPage = async (context: BrowserContext) => {
    try {
      const res = await context.request.get(new URL("/debutly-page-that-does-not-exist", o.origin).href, { timeout: 10_000, maxRedirects: 0 });
      // Sent on to sign in, or anywhere else, says nothing about missing pages.
      return res.status() >= 300 && res.status() < 400 ? undefined : { status: res.status(), body: (await res.text()).slice(0, 20_000) };
    } catch {
      return undefined;
    }
  };

  /** Whether an agent saw a link to a page on one that strangers get to, showing what they see there. */
  const linkedPublicly = (path: string) =>
    (o.sessions ?? []).some((s) =>
      s.steps.some(({ observation }) => {
        const from = pathOf(observation.url);
        const shown = publicPages.get(from);
        // Many apps show members something else at "/".
        return shown !== undefined && linksOf(observation).some((l) => l.to === path) && (from !== "/" || showsTheSame(observation.text, shown));
      }),
    );

  /** Opened as a stranger: pages only agents who had signed in came to. */
  const tryPrivate = async (context: BrowserContext) => {
    const page = await context.newPage();
    const signals = new SignalCollector(page);
    const paths = [...pagesSeen(o.sessions ?? [], o.origin)].filter(([path]) => !publicPages.has(path) && !publicKinds.has(pageKind(path)) && onlyShows(path) && !linkedPublicly(path));
    const kinds = new Set<string>();
    const opens: { path: string; text: string; shown: string }[] = [];
    for (const [path, text] of paths) {
      const kind = pageKind(path);
      if (kinds.size >= MAX_PRIVATE || kinds.has(kind) || (await o.shouldStop?.())) continue;
      kinds.add(kind);
      const opened = await open(page, path);
      await settle(page);
      if (!opened?.response) continue;
      // Sent to sign in, refused, or shown something else: as it should be.
      if (opened.response.status() >= 400 || pathOf(page.url()) !== path) refused.add(path);
      else {
        const shown = (await observe(page).catch(() => undefined))?.text;
        if (shown && showsTheSame(text, shown)) opens.push({ path, text, shown });
      }
    }
    signals.drain();
    for (const { path, text, shown } of opens) {
      const why = whyPrivate(path, shown, refused, o.sessions ?? [], o.origin);
      if (!why || (await o.shouldStop?.())) continue;
      signals.mark();
      const opened = await open(page, path);
      await signals.answers(o.shouldStop);
      await settle(page);
      if (!opened?.response || pathOf(page.url()) !== path) {
        signals.drain();
        continue;
      }
      const observation = await observe(page).catch(() => undefined);
      if (!observation || !showsTheSame(text, observation.text)) {
        signals.drain();
        continue;
      }
      await record(page, observation, signals, {
        signedIn: false, linked: false, reasoning: "Page check, signed out, on a page only signed-in agents had come to.",
        checks: [{ kind: "check", check: "open_page", url: page.url(), subject: pageKind(path), title: `${path} opens without signing in`, detail: `${why}, and no public page links to it. A browser that never signed in shows most of the same content there. If it isn't meant to be public, the page or the data behind it has no check of who is asking.` }],
      });
    }
    await page.close();
  };

  /** Where to go signed in: what this agent had open, and what turned a stranger away. */
  const memberStarts = (): Target[] => {
    const mine = (o.sessions ?? []).filter((s) => !o.stateOf || s.agentId === o.stateOf);
    const linked = new Map<string, Target["from"]>();
    const acts = new Set<string>();
    for (const { observation } of mine.flatMap((s) => s.steps)) {
      for (const { to, text, shows } of linksOf(observation)) {
        if (!shows) acts.add(to);
        else if (!linked.has(to)) linked.set(to, { path: pathOf(observation.url), text });
      }
    }
    const tried = new Set(["/", ...retry.map((t) => t.path)]);
    const seen = [...pagesSeen(mine, o.origin).keys()]
      // Without knowing whose session it is, one record's page may be another account's.
      .filter((path) => !tried.has(path) && (o.stateOf || pageKind(path) === path) && onlyShows(path) && (linked.has(path) || !acts.has(path)))
      .map((path) => ({ path, from: linked.get(path) }));
    // Last what turned a stranger away: by then it is known whether the session is good.
    return [...seen, ...retry.filter((t) => t.path !== "/")];
  };

  const contextWith = (state?: BrowserState) => o.browser.newContext(state ? { storageState: state } : {});
  const stranger = await contextWith();
  try {
    await walk(stranger, [{ path: "/" }], o.state ? MAX_PUBLIC : MAX_PAGES, false);
    const room = MAX_PAGES - count.out;
    if (!stopped) await tryPrivate(stranger);
    if (!stopped && o.state) {
      const member = await contextWith(o.state);
      try {
        const cookies = await member.cookies(o.origin);
        signedOutEarly = !(await walk(member, [{ path: "/" }, ...memberStarts()], room, true));
        const last = steps.at(-1);
        if (last) last.signals.push(...settingChecks({ url: `${o.origin}/`, headers: { "x-frame-options": "-", "x-content-type-options": "-" }, cookies }));
      } finally {
        await member.close();
      }
    }
  } finally {
    await stranger.close();
  }
  const pages = [
    `${steps.length} page${steps.length === 1 ? "" : "s"} opened, ${o.state ? `signed out and signed in (${count.out} and ${count.in})` : "signed out only"}`,
    ...(left.size ? [`${left.size} more ${left.size === 1 ? "was" : "were"} linked but not opened`] : []),
    ...(signedOutEarly ? ["the app signed the page check out, so it stopped looking at signed-in pages there"] : []),
  ].join("; ");
  return { agentId: o.persona.id, personaName: o.persona.name, goal: "", steps, outcome: stopped ? "cancelled" : "success", outcomeNote: stopped ? `run cancelled after ${pages}` : `${pages}.` };
}
