import { readFile, stat } from "node:fs/promises";
import type { Download, Page, Request, Response } from "playwright";
import type { Signal } from "../types";

const BODY_CHARS = 500;
/** How long a step waits for server-error bodies still being read before it is stored without them. */
const BODY_WAIT_MS = 2000;
/** Replies longer than this are not read for an error: a data download is not a reply that failed. */
const REPLY_MAX_BYTES = 256 * 1024;
/** Requests the app makes itself, whose JSON reply is how it tells the page what happened. */
const APP_REQUESTS = new Set(["fetch", "xhr"]);
const MESSAGE_CHARS = 200;
/** Downloads a person would open and read as text, and how much of the start is read out. */
const TEXT_FILE = /\.(csv|tsv|txt|json|md|ics|vcf|xml)$/i;
const FILE_MAX_BYTES = 2 * 1024 * 1024;
const FILE_CHARS = 600;

/** A page, or an answer the page was waiting for, slower than this after a click is reported. */
export const SLOW_FOLLOWED_MS = 5_000;
/** On a slow connection everything takes longer; only what is slow even for that is reported. */
const SLOW_ON_SLOW_NETWORK_MS = 15_000;
/** How long an agent waits for the page a click asked for, and for the answers to what it set off. */
const PAGE_WAIT_MS = 30_000;
const PAGE_WAIT_SLOW_NETWORK_MS = 90_000;
const ANSWER_WAIT_MS = 15_000;
/** An answer that has begun but not ended (a streamed reply, a connection kept open) is followed until the page's words stand still this long, within the same wait. */
const STILL_MS = 4_000;

const TEXT_LENGTH = "document.body ? document.body.textContent.length : 0";
/**
 * Whether the page shows a person that it is busy: a spinner or placeholder that keeps moving, a bar
 * without a value, or words like "Saving…". A name alone won't do: "file-uploader" has "loader" in it,
 * and a wrapper keeps its name around what has loaded, so one with text in it isn't a spinner.
 */
const SHOWS_WAITING = `(() => {
  const inSight = (e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const moves = (e) => !e.textContent.trim() && (e.querySelector('[repeatCount="indefinite"]') ||
    e.getAnimations({ subtree: true }).some((a) => a.effect && a.effect.getTiming().iterations === Infinity));
  if ([...document.querySelectorAll('[aria-busy="true"], [role="progressbar"]:not([aria-valuenow])')].some(inSight)) return true;
  if ([...document.querySelectorAll('[class*="spin" i], [class*="loader" i], [class*="loading" i], [class*="skeleton" i]')].some((e) => inSight(e) && moves(e))) return true;
  return /\\b(please wait|(loading|saving|sending|submitting|processing|creating|updating|working)\\b[^\\n]{0,30}(\\.\\.\\.|…))|^(loading|saving)$/im.test(document.body ? document.body.innerText : '');
})()`;

/**
 * The error a GraphQL reply carries when it has no result: "errors" with no "data". A reply that
 * has a result as well is the app working around one failed field, so it is not an error here.
 */
export function apiErrorIn(body: string): string | undefined {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!reply || typeof reply !== "object" || Array.isArray(reply)) return undefined;
  const { errors, data } = reply as { errors?: unknown; data?: unknown };
  if (!Array.isArray(errors) || !errors.length || (data !== undefined && data !== null)) return undefined;
  const first = errors[0] as { message?: unknown } | null;
  const message = typeof first?.message === "string" ? first.message.replace(/\s+/g, " ").trim() : "";
  return message ? message.slice(0, MESSAGE_CHARS) : undefined;
}

const addressOf = (url: string) => url.split(/[?#]/)[0];

/** How a downloaded file begins, and its lines: whether an export holds what was asked for is in the file, not on the page. */
async function readStart(download: Download): Promise<{ text: string; lines: number } | undefined> {
  const path = await download.path();
  if ((await stat(path)).size > FILE_MAX_BYTES) return undefined;
  const all = (await readFile(path, "utf8")).replace(/^\uFEFF/, "").trimEnd();
  return { text: all.length > FILE_CHARS ? `${all.slice(0, FILE_CHARS)}…` : all, lines: all ? all.split(/\r?\n/).length : 0 };
}

export class SignalCollector {
  private buffer: Signal[] = [];
  private reading = new Set<Promise<void>>();
  /** The page asked for and not yet in. */
  private arriving?: { request: Request; at: number };
  private loaded?: { url: string; ms: number };
  /** What the page itself has asked for since the last mark() and doesn't have whole: when it asked, and whether the answer has begun. */
  private readonly waiting = new Map<Request, { since: number; begun: boolean }>();
  /** Addresses that never answered in time (a long poll): not waited for again. */
  private readonly endless = new Set<string>();
  /** Addresses whose answer began and stayed open (a live feed): the next one is waited for, but not followed to its end. */
  private readonly feeds = new Set<string>();
  private readonly slowAnswers = new Set<string>();
  private sent = 0;
  private timing?: { slowNetwork: boolean };

  constructor(private readonly page: Page) {
    page.on("request", (r) => this.asked(r));
    page.on("requestfinished", (r) => this.waiting.delete(r));
    page.on("requestfailed", (r) => this.failed(r));
    page.on("domcontentloaded", () => this.arrived());
    page.on("console", (msg) => {
      if (msg.type() === "error") this.buffer.push({ kind: "console_error", message: msg.text(), url: page.url() });
    });
    page.on("pageerror", (err) => {
      this.buffer.push({ kind: "page_error", message: err.message, url: page.url() });
    });
    page.on("response", (res) => {
      this.answered(res.request());
      if (res.status() < 400) {
        this.readApiReply(page, res);
        return;
      }
      // A failed navigation belongs to the page that was requested, not the one being left.
      const url = res.request().isNavigationRequest() ? res.url() : page.url();
      const startedAt = res.request().timing().startTime;
      const signal: Signal = { kind: "http_error", status: res.status(), requestUrl: res.url(), url, startedAt: startedAt > 0 ? startedAt : undefined, at: Date.now() };
      this.buffer.push(signal);
      // A server error often says why (e.g. "No API key found"). Read the start of it; it lands on
      // the same signal object, which findings read once the run is over.
      if (res.status() >= 500) {
        const read = res
          .text()
          .then((text) => {
            if (signal.kind === "http_error") signal.body = text.slice(0, BODY_CHARS);
          })
          .catch(() => {})
          .finally(() => this.reading.delete(read));
        this.reading.add(read);
      }
    });
    // Generating a report often only downloads a file; without this the agent saw "nothing
    // visibly changed" and concluded the button was broken.
    page.on("download", (download) => {
      const signal: Signal = { kind: "download", filename: download.suggestedFilename(), url: page.url() };
      this.buffer.push(signal);
      if (!TEXT_FILE.test(signal.filename)) return;
      const read = readStart(download)
        .then((file) => void Object.assign(signal, file))
        .catch(() => {}) // it was cancelled, or the browser runs on another machine
        .finally(() => this.reading.delete(read));
      this.reading.add(read);
    });
    // Playwright dismisses dialogs by default, so every confirm() would read as Cancel. Answer OK,
    // as a person going along with the app would, and let the agent know what it asked.
    page.on("dialog", (dialog) => {
      this.buffer.push({ kind: "dialog", dialogType: dialog.type(), message: dialog.message(), url: page.url() });
      dialog.accept().catch(() => {});
    });
  }

  private asked(r: Request): void {
    this.sent++;
    if (r.isNavigationRequest()) {
      let main = false;
      try {
        main = r.frame() === this.page.mainFrame();
      } catch {
        // its frame is already gone
      }
      if (main && !r.redirectedFrom()) this.arriving = { request: r, at: Date.now() };
      else if (main && this.arriving) this.arriving.request = r;
    } else if (APP_REQUESTS.has(r.resourceType())) this.waiting.set(r, { since: Date.now(), begun: false });
  }

  private failed(r: Request): void {
    // A download, or a page the person left before it came: there is nothing to wait for.
    if (this.arriving?.request === r) this.arriving = undefined;
    this.waiting.delete(r);
  }

  /** An answer is timed by its start: a streamed one is on screen long before its end. */
  private answered(r: Request): void {
    const asked = this.waiting.get(r);
    if (!asked) return;
    asked.begun = true;
    this.timeAnswer(r, Date.now() - asked.since, true);
  }

  private arrived(): void {
    if (!this.arriving) return;
    const ms = Date.now() - this.arriving.at;
    this.arriving = undefined;
    this.loaded = { url: this.page.url(), ms };
    if (this.timing && ms >= (this.timing.slowNetwork ? SLOW_ON_SLOW_NETWORK_MS : SLOW_FOLLOWED_MS)) {
      this.buffer.push({ kind: "slow_load", url: this.page.url(), ms, finished: true, slowNetwork: this.timing.slowNetwork, followed: true });
    }
  }

  // On a slow connection an answer's time says little about the app; the page's is enough there.
  private timeAnswer(r: Request, ms: number, finished: boolean): void {
    if (!this.timing || this.timing.slowNetwork || ms < SLOW_FOLLOWED_MS) return;
    const key = addressOf(r.url());
    if (this.slowAnswers.has(key)) return;
    this.slowAnswers.add(key);
    this.buffer.push({ kind: "slow_load", url: this.page.url(), ms, finished, slowNetwork: false, followed: true, request: r.url() });
  }

  /** From here on, slow pages and answers are reported. The first page is timed where it is opened. */
  timePages(slowNetwork: boolean): void {
    this.timing = { slowNetwork };
    this.loaded = undefined;
  }

  /** Before an action: what is asked for from now on is its doing. */
  mark(): void {
    this.sent = 0;
    this.loaded = undefined;
    this.waiting.clear();
  }

  /** How many requests left since mark(). */
  get requests(): number {
    return this.sent;
  }

  /** The page that arrived since mark(), and how long it took. */
  get load(): { url: string; ms: number } | undefined {
    return this.loaded;
  }

  /**
   * After an action: waits for the page it asked for and the answers it set off, as a person
   * watching the spinner does. Without this an agent whose click asked for a slow page looked at the
   * old one, was told nothing had changed, and pressed again.
   */
  async answers(shouldStop?: () => Promise<boolean> | boolean): Promise<void> {
    const start = Date.now();
    const pageWait = this.timing?.slowNetwork ? PAGE_WAIT_SLOW_NETWORK_MS : PAGE_WAIT_MS;
    let words = -1;
    let changedAt = start;
    for (let look = 0; ; look++) {
      const passed = Date.now() - start;
      const page = this.arriving && passed < pageWait;
      const open = [...this.waiting].filter(([r]) => !this.endless.has(addressOf(r.url())));
      const answer = open.some(([, a]) => !a.begun) && passed < ANSWER_WAIT_MS;
      let streaming = false;
      if (!page && !answer && open.some(([r, a]) => a.begun && !this.feeds.has(addressOf(r.url()))) && passed < ANSWER_WAIT_MS) {
        const now = (await this.page.evaluate(TEXT_LENGTH).catch(() => words)) as number;
        if (now !== words) changedAt = Date.now();
        words = now;
        streaming = Date.now() - changedAt < STILL_MS;
      }
      if (!page && !answer && !streaming) break;
      if (shouldStop && look % 10 === 9 && (await shouldStop())) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const open = [...this.waiting].filter(([r]) => !this.endless.has(addressOf(r.url())));
    const unanswered = open.filter(([, a]) => !a.begun);
    // A page that is ready may keep a request open on purpose, to hear of news: only one that shows it is waiting keeps anyone.
    const shown = unanswered.length > 0 && ((await this.page.evaluate(SHOWS_WAITING).catch(() => false)) as boolean);
    if (shown) for (const [r, { since }] of unanswered) this.timeAnswer(r, Date.now() - since, false);
    // One asked for only just now had no time to end.
    for (const [r, { since, begun }] of open) if (Date.now() - since >= STILL_MS) (begun ? this.feeds : this.endless).add(addressOf(r.url()));
    if (this.arriving && this.timing) {
      const { request, at } = this.arriving;
      this.arriving = undefined;
      this.buffer.push({ kind: "slow_load", url: request.url(), ms: Date.now() - at, finished: false, slowNetwork: this.timing.slowNetwork, followed: true });
    }
  }

  /** Reads an app's JSON reply for an error that a 200 status hides, and records it. */
  private readApiReply(page: Page, res: Response): void {
    const request = res.request();
    if (!APP_REQUESTS.has(request.resourceType())) return;
    const type = res.headers()["content-type"] ?? "";
    const length = Number(res.headers()["content-length"] ?? 0);
    if (!type.includes("json") || length > REPLY_MAX_BYTES) return;
    const url = page.url();
    const read = res
      .text()
      .then((text) => {
        if (text.length > REPLY_MAX_BYTES) return;
        const message = apiErrorIn(text);
        if (message) this.buffer.push({ kind: "api_error", message, requestUrl: res.url(), url });
      })
      .catch(() => {}) // a reply the page dropped before it was read
      .finally(() => this.reading.delete(read));
    this.reading.add(read);
  }

  /** A signal the agent loop observed itself, such as a slow page. */
  note(signal: Signal): void {
    this.buffer.push(signal);
  }

  /**
   * Waits, briefly, for the server-error bodies still being read. A step is stored as soon as it
   * ends; a fast 502 was stored without the body that said why it failed (2026-10-17).
   */
  async settle(): Promise<void> {
    if (!this.reading.size) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled([...this.reading]), new Promise((r) => (timer = setTimeout(r, BODY_WAIT_MS)))]);
    clearTimeout(timer);
  }

  drain(): Signal[] {
    const out = this.buffer;
    this.buffer = [];
    return out;
  }
}
