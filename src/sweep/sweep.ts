import type { Browser, BrowserContext, Page, Response } from "playwright";
import { pageKind } from "../agent/progress";
import type { ArtifactStore } from "../artifacts/store";
import { PHONE } from "../browser/execute";
import { observe } from "../browser/observe";
import { atSize, overflow } from "../browser/reflow";
import { settle } from "../browser/settle";
import { SignalCollector } from "../browser/signals";
import type { BrowserState } from "../persona/inclusion";
import { fillsOf, type Observation, type Persona, type Session, type Step } from "../types";
import { checksOf, isSessionCookie, pageFacts, saysNotFound, settingChecks, showsTheSame, type Check } from "./checks";
import { coveredControl } from "./covered";
import { onlyShows, safeForStranger, signsOut, workspaceIn, worksOnce } from "./links";

const MAX_PAGES = 40;
/** Of those, how many as a stranger when there is a session to go in with: a site's articles used up all 40. */
const MAX_PUBLIC = 20;
/** Pages of one kind (/clients/1, /clients/2) opened: the rest look the same. */
const PER_KIND = 2;
/** After this many pages in one folder (/jobs/java-developer-berlin, /jobs/cook-in-hamburg), other pages go first. */
const PER_FOLDER = 5;
const MAX_PRIVATE = 15;
/** A page this slow is opened once more, to tell a slow page from one slow moment. */
const TWICE_FROM_MS = 3_000;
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
  /** Its id: signed in, only addresses this agent had open are opened, as others' records aren't its to see. */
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
/** With its site, as an app may send people to another one to sign in. */
const placeOf = (url: string) => (URL.canParse(url) ? new URL(url).origin + new URL(url).pathname : url);
const folderOf = (path: string) => path.replace(/\/$/, "").split("/").slice(0, -1).join("/");
/** The folder of records like this one: /jobs for /jobs/cook-in-hamburg. None at the top, nor below a language (/en/clients). */
const recordsIn = (path: string) => folderOf(pageKind(path)).replace(/^\/[a-z]{2}(-[a-z]{2})?(?=\/|$)/i, "");

/** The links within the app on a page, and whether to follow each. */
const linksOf = (o: Observation, follow: typeof onlyShows = onlyShows) =>
  o.elements.flatMap((e) => (e.href?.startsWith("/") ? [{ to: e.href.split(/[?#]/)[0], text: e.name || e.ax?.name || "", shows: follow(e.href, e.name, e.ax?.name, e.icon) }] : []));

/** Addresses on the app that agents had open, with what they saw there last. */
export function pagesSeen(sessions: Session[], origin: string): Map<string, string> {
  const seen = new Map<string, string>();
  for (const s of sessions) {
    for (const { observation: o } of s.steps) {
      if (!URL.canParse(o.url) || new URL(o.url).origin !== origin || worksOnce(o.url)) continue;
      seen.set(new URL(o.url).pathname, o.text);
    }
  }
  return seen;
}

const signOutOn = (o: Observation) => o.elements.find((e) => !e.offscreen && signsOut(e.name, e.ax?.name));

const EMAIL = /^\S+@\S+\.\S+$/;
/** Shorter ones ("yes", "20"), and single words, are on many pages. */
const isRecordText = (text: string) => text.length >= 5 && /\S\s+\S/.test(text);
/** The only field of its page, or one that says so: labels come in every language, and some ask "What are you looking for?". */
const maySearch = ({ elements }: Observation, id: number) => {
  const field = elements.find((e) => e.id === id);
  return elements.filter((e) => /^(input|textarea|select)$/.test(e.tag)).length < 2 || (!!field && /search|find|filter|keyword/i.test(`${field.role} ${field.name}`));
};
/** Whether an address carries what was typed, as a search's results do. */
const asksFor = (url: string, text: string) => URL.canParse(url) && [...new URL(url).searchParams.values()].some((v) => v.includes(text));

export interface StrangerFacts {
  origin: string;
  /** Pages that turned a stranger away, and those one got to. */
  refused: { has(path: string): boolean };
  publicPages: { has(path: string): boolean };
  /** False when what members write there is for everyone, as beside public jobs. */
  typedTells?: boolean;
  /** False when everyone is offered to sign out. */
  signOutTells?: boolean;
  /** The page asked for its data and was refused: only its empty frame is open. */
  dataRefused?: boolean;
}

/**
 * What a page shows a stranger that it shouldn't, or undefined when nothing on it says so: what an
 * agent typed that is its own (its address, or a record it made on members' pages), or the app as
 * only members get it. That agents came to it after signing in says nothing: public jobs were reported.
 */
export function shownToStranger(page: Observation, sessions: Session[], { origin, refused, publicPages, typedTells = true, signOutTells = true, dataRefused }: StrangerFacts): string | undefined {
  const at = (o: Observation, paths: { has(path: string): boolean }) => URL.canParse(o.url) && new URL(o.url).origin === origin && paths.has(pathOf(o.url));
  const inside = (o: Observation) => (signOutTells && !!signOutOn(o)) || at(o, refused);
  for (const { steps } of typedTells ? sessions : []) {
    const signedIn = steps.findIndex((s) => inside(s.observation));
    for (const [i, { action, observation }] of steps.entries()) {
      for (const fill of fillsOf(action)) {
        const text = fill.text.trim();
        const record = signedIn >= 0 && i >= signedIn && isRecordText(text) && !at(observation, publicPages) && !maySearch(observation, fill.id);
        if (!(record || EMAIL.test(text)) || !page.text.includes(text) || steps.slice(i + 1).some((s) => asksFor(s.observation.url, text))) continue;
        // Not its own when the app had shown it before, as a demo account's address.
        if (!steps.slice(0, i + 1).some((s) => s.observation.text.includes(text))) return `It shows a stranger "${text.slice(0, 60)}", which an agent had typed in`;
      }
    }
  }
  const out = signOutTells && !dataRefused ? signOutOn(page) : undefined;
  return out && `It shows a stranger "${out.name || out.ax?.name}", as if they had signed in`;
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
  /** The kinds of page they link to, opened or not. */
  const publicKinds = new Set<string>();
  /** Folders of theirs (/jobs): what an agent added there may be for everyone too. */
  const publicFolders = new Set<string>();
  /** A public page offers to sign out, so that says nothing about who a page is for. */
  let signOutForAll = false;
  /** Pages that sent a stranger elsewhere, or answered that they may not see them, and where the stranger ended up. */
  const refused = new Map<string, string>();
  /** Links that turned a stranger away: to be tried again signed in. */
  const retry: Target[] = [];
  /** Linked, but not opened for want of room. */
  const left = new Set<string>();
  /** Linked signed in, but not followed for what it might do. */
  const mayAct = new Set<string>();
  /** What all pages of a workspace have before them (/w/12), left out when judging what an address does. */
  const workspaces = new Set<string>();
  const count = { out: 0, in: 0 };
  let stopped = false;
  let signedOutEarly = false;

  const inWorkspace = (href: string) => href.slice([...workspaces].find((w) => href.startsWith(`${w}/`))?.length ?? 0);
  const showsMember = (href: string, ...names: (string | undefined)[]) => onlyShows(inWorkspace(href), ...names);
  const learnWorkspace = (o: Observation) => {
    const found = workspaceIn(linksOf(o).map((l) => l.to));
    if (found) workspaces.add(found);
  };

  const record = async (page: Page, observation: Observation, signals: SignalCollector, at: { signedIn: boolean; reasoning: string; checks: Check[]; linked: boolean; turnedAway?: boolean; firstLoad?: Step["load"] }) => {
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
    const step: Step = { index, observation, action: { type: "goto", path }, reasoning: at.reasoning, signals: [...own, ...fresh], ...(at.linked ? {} : { guessedUrl: true }), ...(screenshotPath ? { screenshotPath } : {}), ...(at.firstLoad && at.firstLoad !== load ? { firstLoad: at.firstLoad } : {}), ...(load ? { load } : {}) };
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
    /** Agents' addresses that didn't open, with the answer: broken links only once a page here links to them, as agents delete things. */
    const lost = new Map<string, number>();
    /** Pages strangers are turned away from that opened: the session was good. */
    const proofs: string[] = [];
    let opened = 0;
    let signedOut = false;
    while (queue.length) {
      if (await o.shouldStop?.()) {
        stopped = true;
        break;
      }
      // New kinds of page first: second loans and items took the last places, and Reports went unseen (2026-12-25).
      const has = (t: Target) => (folders.get(folderOf(t.path)) ?? 0) < PER_FOLDER;
      const fresh = queue.findIndex((t) => has(t) && !here.has(pageKind(t.path)));
      const target = queue.splice(Math.max(fresh >= 0 ? fresh : queue.findIndex(has), 0), 1)[0];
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
        if (cookiesGone || (proofs.length && (turnedAway || elsewhere) && (await allTurnAway(context, proofs)))) {
          signals.drain();
          signedOut = true;
          break;
        }
        if (response && status < 400 && !elsewhere && refused.has(path)) proofs.push(path);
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
      const expected = turnedAway && !(proofs.length && status !== 429);
      const broken = (from: NonNullable<Target["from"]>, to: string, code: number): Check => ({
        kind: "check", check: "broken_link", url: new URL(from.path, o.origin).href, subject: to,
        title: `The link "${from.text || to}" on ${from.path} leads to ${code < 400 || code === 404 || code === 410 ? "a page that doesn't exist" : `an error (HTTP ${code})`}`,
        detail: `It goes to ${to}, which ${code >= 400 ? `answers HTTP ${code}` : "says it wasn't found"}.`,
      });
      if (!expected && (missing || status >= 400)) {
        if (target.from) checks.push(broken(target.from, target.path, status));
        else lost.set(target.path, status);
      }
      if (!missing && status < 400) {
        checks.push(...checksOf(facts, page.url(), path), ...(await phoneChecks(page, path)));
        if (steps.length === 0 && response) checks.push(...settingChecks({ url: page.url(), headers: await response.allHeaders().catch(() => ({})), cookies: [], missingPage: await missingPage(context) }));
      }
      if (signedIn) learnWorkspace(observation);
      const links = linksOf(observation, signedIn ? showsMember : safeForStranger);
      if (!missing && status < 400) for (const { to, text } of links) if (lost.has(to)) checks.push(broken({ path, text }, to, lost.get(to)!));
      if (!signedIn) {
        if (turnedAway) retry.push(target);
        else publicPages.set(path, observation.text);
        if (elsewhere || (turnedAway && status !== 429)) refused.set(target.path, placeOf(page.url()));
        if (!turnedAway) {
          for (const to of links.map((l) => l.to)) publicKinds.add(pageKind(to));
          if (recordsIn(path)) publicFolders.add(recordsIn(path));
          signOutForAll ||= !!signOutOn(observation);
        }
      }
      opened++;
      left.delete(target.path);
      const firstLoad = signals.load;
      const again = !missing && status < 400 && !elsewhere && (firstLoad?.ms ?? 0) >= TWICE_FROM_MS;
      if (again) {
        await open(page, target.path);
        await signals.answers(o.shouldStop);
        await settle(page);
      }
      await record(page, observation, signals, { signedIn, reasoning: signedIn ? "Page check, signed in." : "Page check, signed out.", checks, linked: !!target.from || target.path === "/", turnedAway: expected, ...(again ? { firstLoad } : {}) });
      if (missing || status >= 400) continue;
      for (const { to, text, shows } of links) {
        if (!shows) {
          if (signedIn) mayAct.add(to);
          continue;
        }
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

  /**
   * Whether pages that opened now all turn it away as they did the stranger: signed out. One that
   * only leads elsewhere, as a welcome page does the second time, isn't enough.
   */
  const allTurnAway = async (context: BrowserContext, paths: string[]) => {
    const page = await context.newPage();
    try {
      for (const path of paths) {
        const opened = await open(page, path);
        await settle(page);
        const status = opened?.response?.status() ?? 0;
        const sentAway = !!opened?.response && pathOf(page.url()) !== path && placeOf(page.url()) === refused.get(path);
        if (status !== 401 && status !== 403 && !sentAway) return false;
      }
      return true;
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

  /** Opens, as a stranger, the pages agents had open that nothing public leads to. */
  const tryPrivate = async (context: BrowserContext) => {
    const page = await context.newPage();
    const signals = new SignalCollector(page);
    const paths = [...pagesSeen(o.sessions ?? [], o.origin)].filter(([path]) => !publicPages.has(path) && !publicKinds.has(pageKind(path)) && safeForStranger(path) && !linkedPublicly(path));
    const kinds = new Set<string>();
    const opens: { path: string; text: string; shown: Observation; dataRefused: boolean }[] = [];
    for (const [path, text] of paths) {
      const kind = pageKind(path);
      if (kinds.size >= MAX_PRIVATE || kinds.has(kind) || (await o.shouldStop?.())) continue;
      kinds.add(kind);
      signals.mark();
      const opened = await open(page, path);
      await signals.answers(o.shouldStop);
      await settle(page);
      const dataRefused = signals.drain().some((s) => s.kind === "http_error" && (s.status === 401 || s.status === 403));
      if (!opened?.response) continue;
      // Sent to sign in, refused, or shown something else: as it should be.
      if (opened.response.status() >= 400 || pathOf(page.url()) !== path) refused.set(path, placeOf(page.url()));
      else {
        const shown = await observe(page).catch(() => undefined);
        if (shown && showsTheSame(text, shown.text)) opens.push({ path, text, shown, dataRefused });
      }
    }
    for (const { path, text, shown, dataRefused } of opens) {
      const why = shownToStranger(shown, o.sessions ?? [], { origin: o.origin, refused, publicPages, typedTells: !publicFolders.has(recordsIn(path)), signOutTells: !signOutForAll, dataRefused });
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
        signedIn: false, linked: false, reasoning: "Page check, signed out, on a page agents had open.",
        checks: [{ kind: "check", check: "open_page", url: page.url(), subject: pageKind(path), title: `${path} opens without signing in`, detail: `${why}, and no public page links to it. A browser that never signed in shows most of the same content there. If it isn't meant to be public, the page or the data behind it has no check of who is asking.` }],
      });
    }
    await page.close();
  };

  /** Where to go signed in: what this agent had open, and what turned a stranger away. */
  const memberStarts = (): Target[] => {
    const mine = (o.sessions ?? []).filter((s) => s.agentId === o.stateOf);
    const looks = mine.flatMap((s) => s.steps.map((step) => step.observation));
    for (const look of looks) learnWorkspace(look);
    const links = looks.flatMap((look) => linksOf(look, showsMember));
    const plain = new Set(links.filter((l) => l.shows).map((l) => l.to));
    const acts = new Set(links.filter((l) => !l.shows && !plain.has(l.to)).map((l) => l.to));
    const tried = new Set(["/", ...retry.map((t) => t.path)]);
    const seen = [...pagesSeen(mine, o.origin).keys()]
      .filter((path) => !tried.has(path) && showsMember(path) && !acts.has(path))
      .map((path) => ({ path }));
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
  for (const step of steps) mayAct.delete(pathOf(step.observation.url));
  const pages = [
    `${steps.length} page${steps.length === 1 ? "" : "s"} opened, ${o.state ? `signed out and signed in (${count.out} and ${count.in})` : "signed out only"}`,
    ...(left.size ? [`${left.size} more ${left.size === 1 ? "was" : "were"} linked but not opened`] : []),
    ...(mayAct.size ? [`${mayAct.size} ${mayAct.size === 1 ? "link was" : "links were"} left alone signed in, as following ${mayAct.size === 1 ? "it" : "them"} may sign out, download or change something`] : []),
    ...(signedOutEarly ? ["the app signed the page check out, so it stopped looking at signed-in pages there"] : []),
  ].join("; ");
  return { agentId: o.persona.id, personaName: o.persona.name, goal: "", steps, outcome: stopped ? "cancelled" : "success", outcomeNote: stopped ? `run cancelled after ${pages}` : `${pages}.` };
}
