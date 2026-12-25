import type { Page, Request } from "playwright";
import type { ArtifactStore } from "../artifacts/store";
import { execute } from "../browser/execute";
import { observe, TEXT_CHARS } from "../browser/observe";
import { ReflowMeter } from "../browser/reflow";
import { isLiveSiteOf } from "../browser/live-site";
import { settle, type SettleOptions } from "../browser/settle";
import { SignalCollector } from "../browser/signals";
import type { EmailMessage, Inbox } from "../inbox/types";
import { Meter, type ModelPrice } from "../llm/meter";
import { RunCancelledError, type LlmClient, type LlmMessage } from "../llm/types";
import type { ActionResult, Persona, Session, Signal, Step } from "../types";
import { seesPages } from "./tester";
import { Coverage } from "./coverage";
import { describeAction } from "./describe";
import { describeEffect } from "./effect";
import { nothingToPressYet, untriedWaysOn } from "./give-up";
import { saidOtherControl } from "./intent";
import { controlLabel } from "./label";
import { NoActionError, parseAgentReply } from "./parse-reply";
import { buildStepMessage, buildSystemPrompt, type AgentIdentity } from "./prompt";

const MAX_REPLY_ATTEMPTS = 3;
/** Steps a session may wait for want of an action in the reply, before that is an engine error. */
const MAX_NO_ACTION_WAITS = 3;
const LINKS_PER_EMAIL = 3;
/** How much of the newest email is read out; older ones by their subject. It stays in what the agent has done so far. */
const EMAIL_TEXT_CHARS = 700;
/** How long the first page may take to arrive; a slow-connection agent needs more than 30 s. */
const FIRST_LOAD_MS = 90_000;
/** A first page slower than this is reported. */
const SLOW_LOAD_MS = 10_000;
/** How long a slow first page's scripts and styles may take to be weighed before it is reported without. */
const WEIGH_MS = 2_000;
/** How often a first page still loading checks whether the run was stopped. */
const STOP_CHECK_MS = 1_000;
/** Testers compare words and numbers, so they read more of a long page. */
const TESTER_TEXT_CHARS = 5_000;
/** A tester that stops with this many steps left, and things it never tried, is asked once to go on. */
const EARLY_FINISH_STEPS = 5;
/** How long a step's screenshot may take before the step goes without one. */
const SCREENSHOT_MS = 15_000;

export interface RunSessionOptions {
  page: Page;
  llm: LlmClient;
  persona: Persona;
  goal: string;
  origin: string;
  maxSteps: number;
  /** Where step screenshots go (a local folder, or S3); none means no screenshots. */
  artifacts?: ArtifactStore;
  identity?: AgentIdentity;
  inbox?: Inbox;
  /** Shared context for the system prompt, e.g. a crew member's company. */
  brief?: string;
  /** Per-agent limits on top of maxSteps. */
  caps?: { maxTokens?: number; maxMs?: number };
  /** The run's kill switch, checked before every step. */
  shouldStop?: () => Promise<boolean> | boolean;
  /** Prices the session's usage; omitted or null leaves the cost unknown. */
  price?: ModelPrice | null;
  /** Called with each step as it completes, e.g. to record it for live views. */
  onStep?: (step: Step) => Promise<void> | void;
  /** How long to let each page finish loading before the agent reads it. */
  settle?: SettleOptions;
  /** How long the first page may take, and from when it counts as slow (defaults: 90 s, 10 s). */
  firstLoad?: { timeoutMs?: number; slowMs?: number };
}

/** The inbox as the agent reads it, each link numbered ("email link 2") so it can be opened without retyping it. */
export function describeInbox(messages: EmailMessage[], numberOf: (link: string) => number): string {
  if (!messages.length) return "checked email → no emails yet";
  const items = messages.map((m, i) => {
    const links = m.links.slice(0, LINKS_PER_EMAIL).map((l) => `[email link ${numberOf(l)}] ${l}`);
    // Links are listed apart, by number.
    const words = i === 0 ? (m.text ?? "").replace(/https?:\/\/\S+/g, "(link)").replace(/\s+/g, " ").trim() : "";
    return `"${m.subject}"${words ? ` which says: "${words.slice(0, EMAIL_TEXT_CHARS)}${words.length > EMAIL_TEXT_CHARS ? "…" : ""}"` : ""}${links.length ? ` links: ${links.join(" ")}` : ""}`;
  });
  return `checked email → ${messages.length} email${messages.length === 1 ? "" : "s"}: ${items.join("; ")}`;
}

/**
 * The emailed link a goto means: "email link 2" by its number, or a mistyped copy of one, the same
 * path and query under a garbled host. An agent retyped a sign-in link as http://127.0.0.0.0.1:…,
 * got "Invalid URL" and gave up (2026-10-25). Undefined when it means no emailed link.
 */
export function emailedLinkMeant(path: string, links: string[]): string | undefined {
  const numbered = /^email ?link ?(\d+)$/i.exec(path.trim());
  if (numbered) return links[Number(numbered[1]) - 1];
  const tail = (u: string) => {
    const start = u.indexOf("//");
    const slash = u.indexOf("/", start < 0 ? 0 : start + 2);
    return slash < 0 ? "" : u.slice(slash);
  };
  const typed = tail(path.trim());
  // Long enough to be a link's own path and token, not a common page like "/login".
  if (typed.length < 20) return undefined;
  return links.find((l) => tail(l) === typed && l !== path.trim());
}

/**
 * Open the app the way a person does: wait for the page, but never fail the session because it
 * is slow. Waiting for every image and font ("load") within Playwright's 30 s ended the
 * slow-connection agents on a test app's home page before their first step, two nights running.
 * Now the agent starts once the document is in (settle() waits for the rest), with up to
 * FIRST_LOAD_MS for that; whatever has arrived by then is what it sees, and it can wait or give up.
 * A slow start is itself a finding. Returns the page and its time, if it arrived.
 */
async function openFirstPage(
  page: Page,
  origin: string,
  signals: SignalCollector,
  slowNetwork: boolean,
  { timeoutMs = FIRST_LOAD_MS, slowMs = SLOW_LOAD_MS }: RunSessionOptions["firstLoad"] = {},
): Promise<Step["load"]> {
  const startedAt = Date.now();
  let finished = true;
  // What its scripts and styles weigh as sent, and how much came uncompressed: a test copy served
  // straight from its container may skip the compression its real hosting does (Twenty's sent
  // 10 MB uncompressed, 2026-10-24), and then a slow page says more about the copy than the app.
  const assets = { files: 0, bytes: 0, uncompressedBytes: 0 };
  const weighing = new Set<Promise<void>>();
  const weigh = (request: Request) => {
    if (request.resourceType() !== "script" && request.resourceType() !== "stylesheet") return;
    const done = (async () => {
      const [{ responseBodySize }, encoding] = await Promise.all([request.sizes(), request.response().then((r) => r?.headerValue("content-encoding"))]);
      assets.files++;
      assets.bytes += responseBodySize;
      if (!encoding || encoding === "identity") assets.uncompressedBytes += responseBodySize;
    })()
      .catch(() => {}) // the page moved on before it could be weighed
      .finally(() => weighing.delete(done));
    weighing.add(done);
  };
  page.on("requestfinished", weigh);
  try {
    await page.goto(origin, { waitUntil: "domcontentloaded", timeout: timeoutMs });
  } catch (err) {
    if (!(err instanceof Error && err.name === "TimeoutError")) throw err;
    finished = false;
  } finally {
    page.off("requestfinished", weigh);
  }
  const ms = Date.now() - startedAt;
  if (!finished || ms >= slowMs) {
    await Promise.race([Promise.allSettled([...weighing]), new Promise((resolve) => setTimeout(resolve, WEIGH_MS))]);
    signals.note({ kind: "slow_load", url: origin, ms, finished, slowNetwork, ...(assets.files ? { assets: { ...assets } } : {}) });
  }
  return finished ? { url: page.url(), ms } : undefined;
}

/**
 * A link or button that opens a new tab puts a person on that tab. The agent's own tab goes there
 * instead (its slow connection and signals stay with it) and new tabs are closed; one outside the
 * product only tells the agent where it went. Seeing no change, agents clicked Cal.diy's "View
 * public page" up to ten times (2026-11-04). A new tab is known by its first request, which leaves
 * as the link is clicked: Playwright hands over the tab itself only once its page starts arriving,
 * which on a slow server can be after the agent's next look.
 */
function watchNewTabs(page: Page): string[] {
  const opened: string[] = [];
  // Only a tab's first address counts: one that sends people on at once could be known by where it
  // led, and then the way out to the live site went unreported.
  const known = new Set<Page>();
  let unnamed = 0;
  const isNew = (tab: Page) => {
    if (known.has(tab)) return false;
    known.add(tab);
    if (!unnamed) return true;
    unnamed--;
    return false;
  };
  page.context().on("request", (r) => {
    if (!r.isNavigationRequest() || r.redirectedFrom()) return;
    let tab: Page | undefined;
    try {
      tab = r.frame().page();
    } catch {
      unnamed++; // a new tab's first request leaves before its frame exists
    }
    if (!tab || (tab !== page && isNew(tab))) opened.push(r.url());
  });
  page.context().on("page", (tab) => {
    if (tab === page) return;
    if (unnamed) isNew(tab); // else its first request is still to come
    void tab.close().catch(() => {});
  });
  return opened;
}

async function followNewTab(page: Page, opened: string[], mayOpen: (url: string) => boolean): Promise<ActionResult["newTab"]> {
  const url = opened.splice(0).at(-1);
  if (!url) return undefined;
  const followed = mayOpen(url);
  if (followed) await page.goto(url).catch(() => {}); // a page that never arrives is read as it is
  return { url, followed };
}

/** Waits for `work`, or until the run is stopped; says which. */
async function stoppedBefore(work: Promise<unknown>, shouldStop: RunSessionOptions["shouldStop"]): Promise<boolean> {
  if (!shouldStop) return work.then(() => false);
  let timer: NodeJS.Timeout | undefined;
  const stopped = new Promise<true>((resolve, reject) => {
    const look = async () => {
      if (await shouldStop()) resolve(true);
      else timer = setTimeout(() => void look().catch(reject), STOP_CHECK_MS);
    };
    timer = setTimeout(() => void look().catch(reject), STOP_CHECK_MS);
  });
  try {
    const first = await Promise.race([work.then(() => false as const), stopped]);
    if (first) work.catch(() => {}); // its page is closed under it
    return first;
  } finally {
    clearTimeout(timer);
  }
}

/** name+2@… is the agent's own when its address is name@…: a tester's second account. */
export function ownAddress(own: string, asked: string | undefined): string | undefined {
  if (!asked || asked.trim().toLowerCase() === own.toLowerCase()) return own;
  const [name, host] = own.toLowerCase().split("@");
  const [askedName, askedHost] = asked.trim().toLowerCase().split("@");
  return askedHost === host && askedName.startsWith(`${name}+`) ? asked.trim() : undefined;
}

const onCopy = (url: string, origin: string) => URL.canParse(url) && new URL(url).origin === new URL(origin).origin;

const onLiveSite = async (o: RunSessionOptions, titles: Set<string>) =>
  !onCopy(o.page.url(), o.origin) && isLiveSiteOf(o.page.url(), await o.page.title().catch(() => ""), titles);

/**
 * When the agent has left the test copy for the product's live site, brings it back to the page of
 * the copy it was last on, before it can sign up or pay there. Returns the link to record. It may
 * have come by way of another site: a sign-in service or a payment page that sends people on.
 */
async function backFromLiveSite(o: RunSessionOptions, lastOnCopy: string | undefined, titles: Set<string>, signals: SignalCollector): Promise<Signal | undefined> {
  if (!lastOnCopy || !(await onLiveSite(o, titles))) return undefined;
  const href = o.page.url();
  // What the live site's own page set off says nothing about the copy.
  signals.drain();
  await o.page.goto(lastOnCopy, { waitUntil: "domcontentloaded" }).catch(() => {});
  return { kind: "live_link", url: lastOnCopy, href };
}

export async function runSession(o: RunSessionOptions): Promise<Session> {
  const signals = new SignalCollector(o.page);
  const system = buildSystemPrompt(o.persona, o.goal, o.inbox ? o.identity : undefined, o.brief);
  const steps: Step[] = [];
  const history: string[] = [];
  const emailedLinks = new Set<string>();
  const meter = new Meter();
  const startedAt = Date.now();
  const base = { agentId: o.persona.id, personaName: o.persona.name, goal: o.goal, steps };
  // The low-vision agent's pages, each measured at 320 CSS pixels wide as it arrives (WCAG 1.4.10).
  const reflow = o.persona.inclusion === "low_vision" ? new ReflowMeter() : undefined;
  // Every way out of the session carries what it spent, and what it measured.
  const end = (outcome: Session["outcome"], outcomeNote: string): Session => ({
    ...base,
    outcome,
    outcomeNote,
    usage: { ...meter.total, costUsd: meter.costUsd(o.price) },
    ...(reflow?.checks.length ? { reflow: [...reflow.checks] } : {}),
  });

  // The first page of a slow app can take over a minute; a stopped run doesn't wait for it.
  const loading = openFirstPage(o.page, o.origin, signals, o.persona.inclusion === "slow_connection", o.firstLoad);
  if (await stoppedBefore(loading, o.shouldStop)) return end("cancelled", "run cancelled");
  const firstLoad = await loading;
  signals.timePages(o.persona.inclusion === "slow_connection");

  // A failure part-way (the provider out of credits, the browser gone) still ends the session
  // with the steps it took: they hold findings, and they were paid for.
  try {
    return await takeSteps(o, { signals, system, steps, history, emailedLinks, meter, startedAt, end, reflow, firstLoad });
  } catch (err) {
    if (err instanceof RunCancelledError) return end("cancelled", err.message);
    return end("error", err instanceof Error ? err.message : String(err));
  }
}

interface SessionState {
  signals: SignalCollector;
  system: string;
  steps: Step[];
  history: string[];
  emailedLinks: Set<string>;
  meter: Meter;
  startedAt: number;
  end: (outcome: Session["outcome"], outcomeNote: string) => Session;
  reflow?: ReflowMeter;
  firstLoad?: Step["load"];
}

/** Far enough down a page to judge it; the whole of a long one would be shrunk past reading. */
const PICTURE_HEIGHT = 1_600;

/** The page as someone sees it who scrolls down a little. Without one, the tester goes by the text. */
async function pictureOf(page: Page): Promise<Buffer | undefined> {
  try {
    const { width, height } = await page.evaluate("({ width: innerWidth, height: Math.max(innerHeight, document.documentElement.scrollHeight) })") as { width: number; height: number };
    return await page.screenshot({ type: "jpeg", quality: 60, scale: "css", fullPage: true, clip: { x: 0, y: 0, width, height: Math.min(height, PICTURE_HEIGHT) }, timeout: SCREENSHOT_MS });
  } catch {
    return undefined;
  }
}

async function takeSteps(o: RunSessionOptions, { signals, system, steps, history, emailedLinks, meter, startedAt, end, reflow, firstLoad }: SessionState): Promise<Session> {
  // The screen-reader agent hears what the browser tells assistive technology and works by keyboard.
  const screenReader = o.persona.inclusion === "screen_reader";
  let noActionWaits = 0;
  const askedBeforeGivingUp = new Set<string>();
  const coverage = o.persona.tester ? new Coverage() : undefined;
  let askedToGoOn = false;
  const titles = new Set<string>();
  let lastOnCopy: string | undefined;
  const opened = watchNewTabs(o.page);
  const mayOpen = (url: string) => new URL(url).origin === new URL(o.origin).origin || emailedLinks.has(url);
  for (let index = 0; index < o.maxSteps; index++) {
    if (o.shouldStop && (await o.shouldStop())) return end("cancelled", "run cancelled");
    const { inputTokens, outputTokens } = meter.total;
    if (o.caps?.maxTokens !== undefined && inputTokens + outputTokens >= o.caps.maxTokens) {
      return end("budget_exhausted", `stopped at the token cap (${o.caps.maxTokens} tokens)`);
    }
    if (o.caps?.maxMs !== undefined && Date.now() - startedAt >= o.caps.maxMs) {
      return end("budget_exhausted", `stopped at the time cap (${Math.round(o.caps.maxMs / 1000)}s)`);
    }
    await settle(o.page, o.settle);
    // A tab the last action opened has had the settle to show itself.
    const prev = steps.at(-1);
    const newTab = await followNewTab(o.page, opened, mayOpen);
    if (newTab && prev) prev.newTab = newTab;
    if (newTab?.followed) await settle(o.page, o.settle);
    // The new tab, or a script, may have gone on to the live site since the action.
    const strayed = await backFromLiveSite(o, lastOnCopy, titles, signals);
    if (strayed) {
      prev?.signals.push(strayed);
      await settle(o.page, o.settle);
      if (await onLiveSite(o, titles)) return end("gave_up", `the test copy kept sending them to its live site (${new URL(o.page.url()).origin}), so they stopped there`);
    }
    await reflow?.measure(o.page);
    const observation = await observe(o.page, coverage ? TESTER_TEXT_CHARS : TEXT_CHARS);
    if (onCopy(observation.url, o.origin)) {
      lastOnCopy = observation.url;
      titles.add(observation.title);
      coverage?.see(observation);
    }
    // Now that we can see the page after the previous action, tell the agent what it did.
    if (prev) {
      const effect = describeEffect(prev.action, prev.observation, observation, prev.signals, prev, { screenReader });
      if (effect) history[history.length - 1] += ` → ${effect}`;
    }
    const picture = o.persona.tester && o.persona.tester !== "sweep" && seesPages(o.persona.tester) ? await pictureOf(o.page) : undefined;
    const messages: LlmMessage[] = [{ role: "user", content: buildStepMessage(observation, history, { screenReader }, coverage?.note(observation, index, o.maxSteps)) }];
    let reply: ReturnType<typeof parseAgentReply> | undefined;
    let raw = "";
    let problem = "";
    let noAction: NoActionError | undefined;
    // Real models occasionally send prose, an empty reply or malformed JSON; say what was wrong and ask again.
    for (let attempt = 0; attempt < MAX_REPLY_ATTEMPTS && !reply; attempt++) {
      raw = await o.llm.complete({ system, messages: [...messages], ...(picture ? { picture } : {}), maxTokens: 4096, onUsage: meter.add });
      try {
        reply = parseAgentReply(raw);
      } catch (err) {
        problem = err instanceof Error ? err.message : String(err);
        noAction = err instanceof NoActionError ? err : undefined;
        messages.push(
          { role: "assistant", content: raw || "(empty reply)" },
          {
            role: "user",
            content: `Your last reply was not valid: ${problem.slice(0, 300)}\nReply with only one JSON object: {"reasoning": string, "action": Action}.`,
          },
        );
      }
    }
    // Asked three times, GLM 5.3 Flash went on sending only its reasoning, often "I will wait", and
    // the agent ended on an engine error (2026-10-24). It waits instead, as someone unsure what to
    // do next would; not for ever.
    if (!reply && noAction && noActionWaits < MAX_NO_ACTION_WAITS) {
      noActionWaits++;
      reply = { reasoning: noAction.reasoning, action: { type: "wait" } };
    }
    if (!reply) {
      return end("error", `${problem} | last reply: ${raw.slice(0, 300) || "(empty)"}`);
    }
    // One more question about the reply just given; an unreadable answer leaves the reply standing.
    const askAgain = async (question: string) => {
      const again = await o.llm.complete({
        system,
        messages: [...messages, { role: "assistant", content: raw }, { role: "user", content: question }],
        ...(picture ? { picture } : {}),
        maxTokens: 4096,
        onUsage: meter.add,
      });
      try {
        const answer = parseAgentReply(again);
        raw = again;
        // What it said was wrong still stands when only the action is asked for again.
        return reply?.problem && !answer.problem ? { ...answer, problem: reply.problem } : answer;
      } catch {
        return undefined;
      }
    };
    // Giving up with a way on in plain sight that it never pressed here, or on a page with nothing
    // to press yet: asked once per page. Still giving up, it gives up.
    if (coverage && reply.action.type === "done" && !askedToGoOn && o.maxSteps - index > EARLY_FINISH_STEPS) {
      const left = [...coverage.unopened().slice(0, 5), ...coverage.untried(observation).slice(0, 5).map((e) => controlLabel(e))];
      if (left.length) {
        askedToGoOn = true;
        reply = (await askAgain(`You have ${o.maxSteps - index - 1} steps left, and haven't tried ${left.join(", ")}. Go on testing if any of it, or anything else in your area, is worth it; otherwise finish. Reply again with one JSON object.`)) ?? reply;
      }
    }
    if (!coverage && reply.action.type === "done" && !reply.action.success && !askedBeforeGivingUp.has(observation.url)) {
      const wayOn = untriedWaysOn(observation, steps, screenReader);
      const ask = wayOn.length
        ? `Before you give up: on this page you haven't tried ${wayOn.map((n) => `"${n}"`).join(", ")}. Someone who wanted to get on would try that first.`
        : nothingToPressYet(observation)
          ? "Before you give up: nothing on this page can be pressed yet, so it may still be loading. Someone who wanted to get on would wait a little first."
          : "";
      if (ask) {
        askedBeforeGivingUp.add(observation.url);
        reply = (await askAgain(`${ask} Reply again with one JSON object: go on, or give up if you are sure.`)) ?? reply;
      }
    }
    // Its words name one control and its action points at another: asked once to check the id.
    const meant = saidOtherControl(reply.reasoning, reply.action, observation, screenReader);
    const chosen = "id" in reply.action ? observation.elements.find((e) => e.id === (reply!.action as { id: number }).id) : undefined;
    if (meant && chosen) {
      const question = `You wrote about ${meant.map((n) => `"${n}"`).join(" or ")}, but your action points at [${chosen.id}] ${controlLabel(chosen, screenReader)}. Check the id: reply again with one JSON object.`;
      reply = (await askAgain(question)) ?? reply;
    }

    let result: ActionResult;
    let historyLine = describeAction(reply.action, observation);
    signals.mark();
    coverage?.act(observation, reply.action);
    if (reply.action.type === "check_email") {
      if (!o.inbox || !o.identity) {
        result = { error: "this agent has no inbox" };
      } else if (!ownAddress(o.identity.email, reply.action.to)) {
        result = { error: `${reply.action.to} is not one of your addresses` };
      } else {
        try {
          const mail = await o.inbox.latest(ownAddress(o.identity.email, reply.action.to)!);
          for (const m of mail) for (const link of m.links) emailedLinks.add(link);
          const numbered = [...emailedLinks];
          historyLine = describeInbox(mail, (link) => numbered.indexOf(link) + 1);
          result = {};
        } catch (err) {
          result = { error: err instanceof Error ? err.message : String(err) };
        }
      }
    } else {
      // An emailed link, by its number or as a mistyped copy, is opened as it was sent.
      const link = reply.action.type === "goto" ? emailedLinkMeant(reply.action.path, [...emailedLinks]) : undefined;
      if (reply.action.type === "goto" && /^email ?link ?\d+$/i.test(reply.action.path.trim()) && !link) {
        result = { error: `there is no ${reply.action.path.trim()}: check your email to see the links` };
      } else {
        const action = link ? { type: "goto" as const, path: link } : reply.action;
        result = await execute(o.page, action, observation, o.origin, (href) => emailedLinks.has(href), { keyboard: screenReader, requests: () => signals.requests });
        await signals.answers(o.shouldStop);
        const live = await backFromLiveSite(o, lastOnCopy, titles, signals);
        if (live) signals.note(live);
      }
    }

    let screenshotPath: string | undefined;
    if (o.artifacts) {
      // JPEG where the store asks for it (the database keeps them small); PNG otherwise. A
      // screenshot that fails (one timed out on a slow page) costs this step
      // its picture, not the agent its session.
      const format = o.artifacts.screenshotFormat;
      try {
        const shot = await o.page.screenshot({ ...(format ?? {}), timeout: SCREENSHOT_MS });
        const name = `${o.persona.id}-${String(index).padStart(3, "0")}`;
        screenshotPath = format
          ? await o.artifacts.put(`${name}.jpg`, shot, "image/jpeg")
          : await o.artifacts.put(`${name}.png`, shot, "image/png");
      } catch (err) {
        console.warn(`[${o.persona.name}] no screenshot for step ${index}: ${err instanceof Error ? err.message.split("\n")[0] : err}`);
      }
    }

    const guessedUrl = reply.action.type === "goto" && !emailedLinks.has(reply.action.path);
    await signals.settle();
    const first = index === 0 ? firstLoad : undefined;
    const load = signals.load ?? first;
    const step: Step = {
      index,
      observation,
      action: reply.action,
      reasoning: reply.reasoning,
      signals: signals.drain(),
      screenshotPath,
      ...result,
      ...(guessedUrl ? { guessedUrl } : {}),
      ...(reply.problem ? { problem: reply.problem } : {}),
      ...(load ? { load } : {}),
      ...(first && first !== load ? { firstLoad: first } : {}),
    };
    steps.push(step);
    await o.onStep?.(step);
    history.push(reply.problem ? `${historyLine} (you reported: "${reply.problem.what.replace(/\s+/g, " ").slice(0, 120)}")` : historyLine);

    if (reply.action.type === "done") {
      return end(reply.action.success ? "success" : "gave_up", reply.action.note);
    }
  }

  return end("budget_exhausted", `stopped after ${o.maxSteps} steps`);
}
