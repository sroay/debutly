import type { Browser, BrowserContext, Page } from "playwright";
import { PHONE } from "../browser/execute";
import { INCLUSION_NEEDS, type CustomerUnit, type InclusionNeed, type Persona } from "../types";

const BRIEFS: Record<InclusionNeed, string> = {
  screen_reader:
    'You are blind and use a screen reader with your keyboard; you cannot use a mouse. You only know what it announces: element roles and names, and the page text. A button or link with an empty name is announced only as "button" or "link", so you cannot tell what it does; avoid it unless you have no other choice. You reach controls with the Tab key, so one the keyboard cannot reach is one you cannot use.',
  low_vision:
    "You have low vision and browse zoomed in to 200%, so pages look cramped and you often have to scroll. Small or low-contrast controls are hard for you to find.",
  slow_connection:
    "You are on a slow, unreliable mobile connection. Pages take several seconds to load; you wait a while before assuming something is broken, but not forever.",
  non_native_english:
    "English is not your first language. You read carefully and slowly, jargon and idioms confuse you, and you sometimes make small typing mistakes.",
};

export const inclusionBrief = (need: InclusionNeed) => BRIEFS[need];

/** Assigns one need to each of the first agents of a run (owner before employees), starting at `offset` so needs rotate between runs. */
export function withInclusion(units: CustomerUnit[], offset: number): CustomerUnit[] {
  let next = 0;
  const assign = (p: Persona): Persona => {
    if (next >= INCLUSION_NEEDS.length) return p;
    const inclusion = INCLUSION_NEEDS[(offset + next++) % INCLUSION_NEEDS.length];
    return { ...p, inclusion };
  };
  return units.map((u) =>
    u.kind === "individual" ? { ...u, person: assign(u.person) } : { ...u, owner: assign(u.owner), employees: u.employees.map(assign) },
  );
}

/**
 * Puts some of the customers on a phone, as about half of most sites' visitors are: whoever is on
 * weak mobile data, and every second one without a need. A screen reader is used by keyboard here
 * and low vision with a zoomed-in laptop, so those keep their screen.
 */
export function withDevices(units: CustomerUnit[]): CustomerUnit[] {
  let next = 0;
  const assign = (p: Persona): Persona => {
    const phone = p.inclusion === "slow_connection" || (!p.inclusion && next++ % 2 === 0);
    return phone ? { ...p, device: "phone" } : p;
  };
  return units.map((u) =>
    u.kind === "individual" ? { ...u, person: assign(u.person) } : { ...u, owner: assign(u.owner), employees: u.employees.map(assign) },
  );
}

// Chrome DevTools' "Slow 3G"-like: 400 ms round trips, 500 kbit/s each way.
const SLOW_NETWORK = { offline: false, latency: 400, downloadThroughput: (500 * 1024) / 8, uploadThroughput: (500 * 1024) / 8 };
const SLOW_NAVIGATION_MS = 90_000;

/** An agent's cookies and local storage, as Playwright saves them. */
export type BrowserState = Awaited<ReturnType<BrowserContext["storageState"]>>;

/** A fresh browser context and page for one agent, shaped by its inclusion need and first language. */
export async function openAgentPage(browser: Browser, need?: InclusionNeed, language?: string, device?: Persona["device"], storageState?: BrowserState): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    // 200% zoom on a 1280×800 laptop lays pages out like a 640×400 viewport.
    ...(need === "low_vision" ? { viewport: { width: 640, height: 400 } } : {}),
    ...(device === "phone" ? { viewport: PHONE, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
    ...(storageState ? { storageState } : {}),
    // Someone whose first language isn't English usually has their browser set to it, so the
    // site hears it in Accept-Language and navigator.language, as it would from them.
    ...(language && language !== "en" ? { locale: language } : {}),
  });
  const page = await context.newPage();
  if (need === "slow_connection") {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", SLOW_NETWORK);
    // At 500 kbit/s a page can take longer than Playwright's 30 s default to arrive; a person on
    // that connection waits, so the agent's navigations do too.
    page.setDefaultNavigationTimeout(SLOW_NAVIGATION_MS);
  }
  return { context, page };
}
