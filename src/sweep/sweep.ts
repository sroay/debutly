import type { Browser, BrowserContext, Page, Response } from "playwright";
import { LEAVES } from "../agent/coverage";
import { pageKind } from "../agent/progress";
import type { ArtifactStore } from "../artifacts/store";
import { PHONE } from "../browser/execute";
import { observe } from "../browser/observe";
import { overflowAt } from "../browser/reflow";
import { settle } from "../browser/settle";
import { SignalCollector } from "../browser/signals";
import type { BrowserState } from "../persona/inclusion";
import type { Observation, Persona, Session, Step } from "../types";
import { checksOf, pageFacts, saysNotFound, settingChecks, showsTheSame, type Check } from "./checks";

const MAX_PAGES = 40;
/** Pages of one kind (/clients/1, /clients/2) opened: the rest look the same. */
const PER_KIND = 2;
const MAX_PRIVATE = 15;
const LOAD_MS = 30_000;
const SCREENSHOT_MS = 15_000;
/** The page check only looks: it never follows a link that might do something, or hand over a file. */
const ACTS = /\b(delete|remove|destroy|cancel|unsubscribe|deactivate|revoke|export|download)\b/i;
const FILE = /\.(pdf|csv|xlsx?|docx?|zip|png|jpe?g|svg|webp|gif|ico|mp4|mp3|xml|json|txt|ics|js|css)$/i;
/** An address that works once (a confirmation, an invite) is not for opening again. */
const ONE_USE = /[?&#](token|code|key|otp|ticket|invite|signature)=|\/(confirm|verify|reset|invite|join|magic|callback|unsubscribe)\/[^/]{8,}/i;

export interface SweepOptions {
  browser: Browser;
  origin: string;
  persona: Persona;
  artifacts?: ArtifactStore;
  /** What the run's agents did, for the pages they found and what they saw there. */
  sessions?: Session[];
  /** A signed-in agent's cookies and storage. */
  state?: BrowserState;
  shouldStop?: () => Promise<boolean> | boolean;
  onStep?: (step: Step) => Promise<void> | void;
}

interface Target {
  path: string;
  /** The page and words of the link that led here. */
  from?: { path: string; text: string };
}

const pathOf = (url: string) => (URL.canParse(url) ? new URL(url).pathname : url);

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

/**
 * Whether a page belongs to those who have signed in. Coming to it only as an agent doesn't make it
 * so: "check your email" comes before signing in, and was reported as open to strangers
 * (2026-12-25). It is private when agents only came to it after a page that turned a stranger
 * away, or when it shows a stranger something an agent typed.
 */
export function isPrivate(path: string, shown: string, refused: ReadonlySet<string>, sessions: Session[], origin: string): boolean {
  const typed = sessions.flatMap((s) => s.steps.flatMap(({ action }) => (action.type === "fill" && action.text.trim().length >= TELLING_CHARS ? [action.text.trim()] : [])));
  if (typed.some((t) => shown.includes(t))) return true;
  const visits = sessions.flatMap((s) => {
    const paths = s.steps.flatMap(({ observation: { url } }) => (URL.canParse(url) && new URL(url).origin === origin ? [new URL(url).pathname] : []));
    const first = paths.indexOf(path);
    return first < 0 ? [] : [paths.slice(0, first).some((p) => refused.has(p))];
  });
  return visits.length > 0 && visits.every(Boolean);
}

/**
 * Opens every page it can find and measures it, with no model: first as a stranger, then with a
 * signed-in agent's session, and at last the pages a stranger was never shown, as a stranger. It
 * reads as one more agent's session, a page a step, so findings, reports and the dashboard take it
 * as they are.
 */
export async function runSweep(o: SweepOptions): Promise<Session> {
  const steps: Step[] = [];
  /** Checks made once for the whole site, or once a page. */
  const made = new Set<string>();
  const publicPaths = new Set<string>();
  const seen = pagesSeen(o.sessions ?? [], o.origin);
  let left = 0;
  let stopped = false;

  const record = async (page: Page, observation: Observation, signals: SignalCollector, reasoning: string, checks: Check[]) => {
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
    // Checks replace the browser's own "HTTP 404" for the same page.
    const fresh = checks.filter((c) => !made.has(`${c.check}:${c.subject}`));
    for (const c of fresh) made.add(`${c.check}:${c.subject}`);
    const linkBroken = checks.some((c) => c.check === "broken_link" && pathOf(observation.url) === c.subject);
    const own = signals.drain().filter((s) => !(linkBroken && s.kind === "http_error" && pathOf(s.requestUrl) === pathOf(observation.url)));
    const step: Step = { index, observation, action: { type: "goto", path: pathOf(observation.url) }, reasoning, signals: [...own, ...fresh], ...(screenshotPath ? { screenshotPath } : {}), ...(load ? { load } : {}) };
    steps.push(step);
    await o.onStep?.(step);
  };

  const open = async (page: Page, path: string): Promise<{ response: Response | null } | undefined> => {
    try {
      return { response: await page.goto(new URL(path, o.origin).href, { waitUntil: "domcontentloaded", timeout: LOAD_MS }) };
    } catch {
      return undefined; // a file, or a page that never came: its slow_load says so
    }
  };

  const walk = async (context: BrowserContext, starts: Target[], signedIn: boolean) => {
    const page = await context.newPage();
    const signals = new SignalCollector(page);
    signals.timePages(false);
    const queue = [...starts];
    const queued = new Set(queue.map((t) => t.path));
    const here = new Map<string, number>();
    while (queue.length) {
      if (await o.shouldStop?.()) {
        stopped = true;
        break;
      }
      const target = queue.shift()!;
      const kind = pageKind(target.path);
      if ((here.get(kind) ?? 0) >= PER_KIND || (signedIn && publicPaths.has(target.path) && target.path !== starts[0].path)) continue;
      if (steps.length >= MAX_PAGES) {
        left++;
        continue;
      }
      here.set(kind, (here.get(kind) ?? 0) + 1);
      signals.mark();
      const opened = await open(page, target.path);
      await signals.answers(o.shouldStop);
      await settle(page);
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
      const path = pathOf(page.url());
      const checks: Check[] = [];
      const status = opened?.response?.status() ?? 0;
      const missing = status === 404 || status === 410 || (status < 400 && saysNotFound(observation.title, facts));
      if (target.from && (missing || status >= 400)) {
        checks.push({
          kind: "check", check: "broken_link", url: new URL(target.from.path, o.origin).href, subject: target.path,
          title: `The link "${target.from.text || target.path}" on ${target.from.path} leads to ${missing ? "a page that doesn't exist" : `an error (HTTP ${status})`}`,
          detail: `It goes to ${target.path}, which ${status >= 400 ? `answers HTTP ${status}` : "says it wasn't found"}.`,
        });
      }
      if (!missing && status < 400) {
        checks.push(...checksOf(facts, page.url(), path));
        const phone = await overflowAt(page, PHONE.width, PHONE.height);
        if (phone && phone.overflowPx > 8 && !phone.exception) {
          checks.push({ kind: "check", check: "phone_width", url: page.url(), subject: path, title: `${path} is too wide for a phone`, detail: `On a phone (${PHONE.width} pixels wide) the page is ${phone.overflowPx} px wider than the screen, so people have to push it sideways to read or press what sticks out.${phone.widest ? ` Widest: ${phone.widest}.` : ""}` });
        }
        if (steps.length === 0 && opened?.response) checks.push(...settingChecks({ url: page.url(), headers: await opened.response.allHeaders().catch(() => ({})), cookies: [], missingPage: await missingPage(context) }));
      }
      if (!signedIn) publicPaths.add(path);
      await record(page, observation, signals, signedIn ? "Page check, signed in." : "Page check, signed out.", checks);
      if (missing || status >= 400) continue;
      for (const e of observation.elements) {
        if (!e.href?.startsWith("/")) continue;
        const to = e.href.split(/[?#]/)[0];
        if (queued.has(to) || LEAVES.test(`${e.name} ${to.replace(/[-_/]/g, " ")}`) || /log-?out|sign-?out/i.test(to) || ACTS.test(`${e.name} ${to.replace(/[-_/]/g, " ")}`) || FILE.test(to) || ONE_USE.test(e.href)) continue;
        queued.add(to);
        queue.push({ path: to, from: { path, text: e.name || e.ax?.name || "" } });
      }
    }
    await page.close();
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

  /** Opened as a stranger: pages only agents who had signed in came to. */
  const tryPrivate = async (context: BrowserContext) => {
    const page = await context.newPage();
    const signals = new SignalCollector(page);
    const paths = [...seen].filter(([path]) => !publicPaths.has(path) && !FILE.test(path) && !LEAVES.test(path.replace(/[-_/]/g, " ")) && !ACTS.test(path.replace(/[-_/]/g, " ")));
    const kinds = new Set<string>();
    const refused = new Set<string>();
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
      if (!isPrivate(path, shown, refused, o.sessions ?? [], o.origin) || (await o.shouldStop?.())) continue;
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
      await record(page, observation, signals, "Page check, signed out, on a page only signed-in agents had come to.", [
        { kind: "check", check: "open_page", url: page.url(), subject: pageKind(path), title: `${path} opens without signing in`, detail: `Agents came to this page only after signing in, and no public page links to it. A browser that never signed in shows most of the same content there. If it isn't meant to be public, the page or the data behind it has no check of who is asking.` },
      ]);
    }
    await page.close();
  };

  const contextWith = (state?: BrowserState) => o.browser.newContext(state ? { storageState: state } : {});
  const stranger = await contextWith();
  try {
    await walk(stranger, [{ path: "/" }], false);
    if (!stopped && o.state) {
      const member = await contextWith(o.state);
      try {
        await walk(member, [{ path: "/" }, ...[...seen.keys()].filter((p) => p !== "/" && !publicPaths.has(p) && !FILE.test(p) && !LEAVES.test(p.replace(/[-_/]/g, " ")) && !ACTS.test(p.replace(/[-_/]/g, " "))).map((path) => ({ path }))], true);
        const last = steps.at(-1);
        if (last) for (const c of settingChecks({ url: `${o.origin}/`, headers: { "x-frame-options": "-", "x-content-type-options": "-" }, cookies: await member.cookies(o.origin) })) last.signals.push(c);
      } finally {
        await member.close();
      }
    }
    if (!stopped) await tryPrivate(stranger);
  } finally {
    await stranger.close();
  }
  const pages = `${steps.length} page${steps.length === 1 ? "" : "s"} opened${o.state ? ", signed out and signed in" : ", signed out only"}${left ? `; ${left} more were linked but not opened` : ""}`;
  return { agentId: o.persona.id, personaName: o.persona.name, goal: "", steps, outcome: stopped ? "cancelled" : "success", outcomeNote: stopped ? `run cancelled after ${pages}` : `${pages}.` };
}
