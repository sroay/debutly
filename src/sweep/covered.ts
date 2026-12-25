import type { Page } from "playwright";

export interface CoveredControl {
  /** What it says, or "" when it has no name. */
  name: string;
  /** "button", "link" or "field". */
  what: string;
  /** What the thing over it says. */
  by: string;
}

// A control on this screen that no scrolling brings out from under something that stays in place:
// a save bar under the tab bar at the bottom of a phone, the last button of a page that ends behind
// one. Only looks: it scrolls and asks what is on top at five points of the control, and puts the
// page back. What passes that test is looked at again after a real wait, as bars that slide away
// while people scroll don't count. What people may close (a dialog, a banner, a toast) doesn't
// either, and a close button can be anything: only a bar that is nothing but its tabs or links does.
// A string, like SCAN_SCRIPT: tsx injects helpers into functions the page lacks.
const COVERED_SCRIPT = `(async () => {
  const MAX_CONTROLS = 300, MAX_CONFIRMED = 5, SLIDE_MS = 350;
  const stays = (el) => /^(fixed|sticky)$/.test(getComputedStyle(el).position);
  if (![...document.querySelectorAll('body *')].some(stays)) return null;

  const seen = (el) => !el.checkVisibility || el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const text = (el) => (el.innerText || '').replace(/\\s+/g, ' ').trim();
  const DIALOG = 'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
  const CONTROLS = 'a, button, input, select, textarea, summary, [role="button"], [role="tab"]';
  const NAV = 'nav, [role="navigation"], [role="tablist"]';
  const leads = (c) => c.matches('a[href]') && !/^(#|javascript:|$)/i.test(c.getAttribute('href'));
  const drawn = (el) => { const r = el.getBoundingClientRect(); return seen(el) && r.width > 4 && r.height > 4; };
  /** Words or pictures beside its controls: it says something, or has a cross to press that is no button. */
  const loose = (bar) => [bar, ...bar.querySelectorAll('*')].some((e) => !e.closest(CONTROLS) && drawn(e) && (!e.firstElementChild || [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())));
  /** The buttons of el's own form, links to pages, or navigation made of buttons. Links with a button among them may be an offer to close. */
  const lasting = (bar, el) => {
    const inside = [...bar.querySelectorAll(CONTROLS)].filter(drawn);
    if (inside.some((c) => c.form && c.form === el.form)) return true;
    const nav = !!bar.closest(NAV) || !!bar.querySelector(NAV);
    return inside.length > 1 && !loose(bar) && (inside.every(leads) || (nav && !inside.some(leads)));
  };
  /** Lies in place at the top of the screen itself, as a search field parked behind the header until it's asked for. */
  const parked = (el, bar) => {
    if (bar.getBoundingClientRect().top > 0) return false;
    while (el && !/^(fixed|absolute)$/.test(getComputedStyle(el).position)) el = el.parentElement;
    return !!el;
  };
  /** What goes away again, or is meant to be in front. */
  const passing = (bar, el) => {
    if (!lasting(bar, el) || parked(el, bar)) return true;
    if (bar.closest(DIALOG + ', [role="alert"], [role="status"]') || [...bar.querySelectorAll(DIALOG)].some(seen)) return true;
    if (/cookie|consent|gdpr|devtools/i.test(bar.id + ' ' + (bar.getAttribute('class') || '') + ' ' + (bar.getAttribute('aria-label') || '') + ' ' + text(bar).slice(0, 300))) return true;
    const r = bar.getBoundingClientRect();
    const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0), h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
    return w * h > innerWidth * innerHeight / 2;
  };
  /** What stays in place over el at a point, or null when a press there reaches el or meets something else. */
  const over = (el, x, y) => {
    const hit = document.elementFromPoint(x, y);
    if (!hit || el.contains(hit) || hit.contains(el) || [...(el.labels || [])].some((l) => l.contains(hit))) return null;
    let bar = hit;
    while (bar && !stays(bar)) bar = bar.parentElement;
    return bar && !bar.contains(el) && !passing(bar, el) ? bar : null;
  };
  // Cut off by a box around it, as a folded section's controls are: nobody sees those anyway.
  const cutOff = (el, r) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const style = getComputedStyle(p);
      const b = p.getBoundingClientRect();
      if (style.overflow !== 'visible' && (r.right <= b.left || r.left >= b.right || r.bottom <= b.top || r.top >= b.bottom)) return true;
      if (style.position === 'fixed') return false; // boxes further out don't cut it
    }
    return false;
  };
  const coveredHere = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || cutOff(el, r)) return null;
    let bar = null;
    for (const [px, py] of [[0.5, 0.5], [0.15, 0.2], [0.85, 0.2], [0.15, 0.8], [0.85, 0.8]]) {
      bar = over(el, r.left + r.width * px, r.top + r.height * py);
      if (!bar) return null;
    }
    return bar;
  };
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const everywhere = async (el, ms) => {
    let bar = null;
    // Sideways too, where something scrolls that way: a table whose first column stays, a strip of chips.
    let sideways = false;
    for (let p = el.parentElement; p; p = p.parentElement) sideways ||= p.scrollWidth > p.clientWidth;
    for (const inline of sideways ? ['nearest', 'center', 'start', 'end'] : ['nearest']) {
      for (const block of ['center', 'start', 'end']) {
        el.scrollIntoView({ block, inline, behavior: 'instant' });
        if (ms) await wait(ms);
        bar = coveredHere(el);
        if (!bar) return null;
      }
    }
    return bar;
  };
  /** Can be pressed as the page is, before anything is scrolled. */
  const reached = (el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  };

  const scrolled = [document.scrollingElement, ...document.querySelectorAll('body, body *')].filter((e) => e && (e.scrollHeight > e.clientHeight || e.scrollWidth > e.clientWidth)).map((e) => [e, e.scrollLeft, e.scrollTop]);
  const putBack = () => { for (const [e, left, top] of scrolled) if (e.scrollLeft !== left || e.scrollTop !== top) e.scrollTo({ left, top, behavior: 'instant' }); };
  try {
    // A "skip to content" link waits behind the header until the keyboard reaches it.
    const controls = [...document.querySelectorAll('a[href], button, input, select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="combobox"]')]
      .filter((el) => el.type !== 'hidden' && !/^#[^/!]/.test(el.getAttribute('href') || '') && seen(el) && !el.closest('[aria-hidden="true"], [inert]') && getComputedStyle(el).pointerEvents !== 'none')
      .slice(0, MAX_CONTROLS)
      .filter((el) => !reached(el));
    const found = [];
    for (const el of controls) if (await everywhere(el, 0)) found.push(el);
    // The one people come for first: "Save" rather than the "Cancel" beside it.
    const rank = (el) => (el.type === 'submit' ? 0 : el.tagName === 'A' ? 2 : 1);
    for (const el of found.sort((a, b) => rank(a) - rank(b)).slice(0, MAX_CONFIRMED)) {
      const bar = await everywhere(el, SLIDE_MS);
      if (!bar) continue;
      const label = el.getAttribute('aria-label') || (el.labels && el.labels[0] && text(el.labels[0])) || (el.tagName === 'SELECT' ? '' : text(el)) || (/^(submit|button|reset)$/.test(el.type) && el.value) || el.getAttribute('placeholder') || el.title || '';
      const role = el.getAttribute('role');
      const what = role === 'button' || el.tagName === 'BUTTON' || el.tagName === 'SUMMARY' || /^(submit|button|reset|image)$/.test(el.type) ? 'button' : el.tagName === 'A' || role === 'link' ? 'link' : 'field';
      return { name: label.replace(/\\s+/g, ' ').trim().slice(0, 60), what, by: (bar.getAttribute('aria-label') || text(bar)).slice(0, 60) };
    }
    return null;
  } finally {
    putBack();
  }
})()`;

/** The first control on the page, at the window's size now, that something staying in place hides for good. */
export const coveredControl = (page: Page) => page.evaluate(COVERED_SCRIPT) as Promise<CoveredControl | null>;
