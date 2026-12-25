import { fillsOf, type Action, type InteractiveElement, type Observation } from "../types";
import { pageKind } from "./progress";

const MAX_CONTROLS = 12;
const MAX_PAGES = 10;
/** What a tester is not nudged towards: it would end the session, or leave files behind. */
export const LEAVES = /\b(log ?-?out|sign ?-?out)\b|تسجيل الخروج/i;

const pathOf = (url: string) => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};
const labelOf = (e: InteractiveElement) => `${e.role} "${e.name || e.ax?.name || e.icon || ""}"`;
/** The page a link within the site leads to, or undefined. */
const linkedPage = (href: string | undefined) => (href?.startsWith("/") ? href.split(/[?#]/)[0] : undefined);

interface PageCover {
  controls: Set<string>;
  tried: Set<string>;
}

/**
 * What a tester has seen and used so far, page by page. Left to itself a model goes back to the
 * pages it knows; told what it hasn't tried, it moves on, and the report can say what nobody tested.
 */
export class Coverage {
  private readonly pages = new Map<string, PageCover>();
  /** Page → an address of it that a link gave. */
  private readonly linked = new Map<string, string>();
  /** Pages it asked for, shown or not: one that sends it to sign in instead is not pressed on it again. */
  private readonly asked = new Set<string>();

  see(obs: Observation): void {
    const page = this.page(pathOf(obs.url));
    for (const e of obs.elements) {
      if (!e.offscreen && !e.disabled) page.controls.add(labelOf(e));
      const to = linkedPage(e.href);
      if (to && !LEAVES.test(e.name) && !this.linked.has(pageKind(to))) this.linked.set(pageKind(to), to);
    }
  }

  act(obs: Observation, action: Action): void {
    const el = "id" in action ? obs.elements.find((e) => e.id === action.id) : undefined;
    const to = linkedPage(action.type === "goto" ? action.path : el?.href);
    if (to) this.asked.add(pageKind(to));
    if (el) this.page(pathOf(obs.url)).tried.add(labelOf(el));
    for (const { id } of fillsOf(action)) {
      const field = obs.elements.find((e) => e.id === id);
      if (field) this.page(pathOf(obs.url)).tried.add(labelOf(field));
    }
  }

  private page(path: string): PageCover {
    const kind = pageKind(path);
    let page = this.pages.get(kind);
    if (!page) this.pages.set(kind, (page = { controls: new Set(), tried: new Set() }));
    return page;
  }

  /** Controls in front of the tester that it hasn't used on this page; links to pages it knows are left out. */
  untried(obs: Observation): InteractiveElement[] {
    const { tried } = this.page(pathOf(obs.url));
    const listed = new Set<string>();
    return obs.elements.filter((e) => {
      const label = labelOf(e);
      const to = linkedPage(e.href);
      if (e.disabled || e.offscreen || tried.has(label) || listed.has(label) || LEAVES.test(e.name) || (to && this.pages.has(pageKind(to)))) return false;
      listed.add(label);
      return true;
    });
  }

  /** Pages some link led to that the tester never opened. */
  unopened(): string[] {
    return [...this.linked].filter(([kind]) => !this.pages.has(kind)).map(([, path]) => path);
  }

  /** Every page some link led to, opened or not. */
  get links(): string[] {
    return [...this.linked.values()];
  }

  get opened(): string[] {
    return [...this.pages.keys()];
  }

  /** Added to a tester's page: where it is in its steps, and what is left to try. */
  note(obs: Observation, step: number, maxSteps: number): string {
    const untried = this.untried(obs);
    const unopened = this.unopened().filter((path) => !this.asked.has(pageKind(path)));
    const more = (n: number, max: number) => (n > max ? `, and ${n - max} more` : "");
    const left = maxSteps - step;
    const pages = `${unopened.slice(0, MAX_PAGES).join(", ")}${more(unopened.length, MAX_PAGES)}`;
    const one = unopened.length === 1;
    // Named quietly from the start, unopened pages were still unopened at the end.
    const late = step * 2 >= maxSteps && left > 3;
    return [
      `Step ${step + 1} of ${maxSteps}.${left <= 3 ? " Nearly out of steps: finish with done, and in the note list what you checked, what was wrong and what you didn't get to." : ""}`,
      untried.length ? `Not tried on this page yet: ${untried.slice(0, MAX_CONTROLS).map((e) => `[${e.id}] ${labelOf(e)}`).join(", ")}${more(untried.length, MAX_CONTROLS)}.` : "Everything on this page has been tried once.",
      !unopened.length
        ? ""
        : late
          ? `You have used ${step} of your ${maxSteps} steps and never opened ${one ? "1 page you saw a link to" : `${unopened.length} pages you saw links to`}: ${pages}. ${one ? "Open it next." : "Open them next, those in your area first."}`
          : `Linked, but you haven't opened: ${pages}.`,
    ]
      .filter(Boolean)
      .join("\n");
  }
}
