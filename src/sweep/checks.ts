import type { Page } from "playwright";
import type { Signal } from "../types";

export type Check = Extract<Signal, { kind: "check" }>;

export interface PageFacts {
  images: { src: string; broken: boolean; unnamed: boolean }[];
  /** Links to a part of this page that isn't there. */
  lostAnchors: { text: string; href: string }[];
  heading: string;
  words: number;
  /** A form that would send a password in the address bar. */
  passwordInUrl: boolean;
}

// A string, like SCAN_SCRIPT: tsx injects helpers into functions the page lacks.
const FACTS_SCRIPT = `(() => {
  const shown = (el) => (typeof el.checkVisibility === 'function' ? el.checkVisibility({ visibilityProperty: true }) : true);
  const name = (el) => (el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
  const images = [...document.images].filter((i) => shown(i) && (i.currentSrc || i.getAttribute('src'))).slice(0, 200).map((i) => ({
    src: (i.currentSrc || i.src).startsWith('data:') ? 'an inline image' : (i.currentSrc || i.src).slice(0, 300),
    broken: i.complete && i.naturalWidth === 0,
    unnamed: !i.hasAttribute('alt') && !i.getAttribute('aria-label') && !i.getAttribute('aria-labelledby') && !i.closest('[aria-hidden="true"]') && !/^(presentation|none)$/.test(i.getAttribute('role') || ''),
  }));
  const lostAnchors = [...document.querySelectorAll('a[href]')].filter((a) => {
    if (a.origin !== location.origin || a.pathname !== location.pathname || a.hash.length < 2 || /^#(top$|[/!:])/.test(a.hash) || !shown(a)) return false;
    let id = a.hash.slice(1);
    try { id = decodeURIComponent(id); } catch {}
    return !document.getElementById(id) && !document.getElementsByName(id).length;
  }).slice(0, 20).map((a) => ({ text: name(a), href: a.hash }));
  const h = document.querySelector('h1, h2');
  // React gives a form handled by a function a "javascript:" address, which sends nothing.
  const sends = (f) => {
    try { return /^https?:$/.test(new URL(f.getAttribute('action'), document.baseURI).protocol); } catch { return false; }
  };
  const passwordInUrl = [...document.forms].some((f) => f.method === 'get' && f.hasAttribute('action') && sends(f) && f.querySelector('input[type="password"][name]'));
  return { images, lostAnchors, heading: h ? name(h) : '', words: ((document.body && document.body.innerText) || '').split(/\\s+/).filter(Boolean).length, passwordInUrl };
})()`;

export const pageFacts = (page: Page) => page.evaluate(FACTS_SCRIPT) as Promise<PageFacts>;

const file = (src: string) => src.split(/[?#]/)[0].split("/").pop() || src;
const some = (items: string[], max = 4) => [...new Set(items)].slice(0, max).join(", ") + (new Set(items).size > max ? `, and ${new Set(items).size - max} more` : "");

/** What a page's images and links within the page say. */
export function checksOf(facts: PageFacts, url: string, path: string): Check[] {
  const out: Check[] = [];
  const broken = facts.images.filter((i) => i.broken);
  if (broken.length) {
    out.push({ kind: "check", check: "broken_image", url, subject: path, title: `${broken.length === 1 ? "An image" : `${broken.length} images`} on ${path} ${broken.length === 1 ? "doesn't" : "don't"} load`, detail: `Visitors see a broken picture or a gap: ${some(broken.map((i) => file(i.src)))}.` });
  }
  const unnamed = facts.images.filter((i) => i.unnamed && !i.broken);
  if (unnamed.length) {
    out.push({ kind: "check", check: "missing_alt", url, subject: path, title: `${unnamed.length === 1 ? "An image" : `${unnamed.length} images`} on ${path} ${unnamed.length === 1 ? "has" : "have"} no description`, detail: `No alt attribute on ${some(unnamed.map((i) => file(i.src)))}. A screen reader reads the file's name out, or says only "image".` });
  }
  for (const a of facts.lostAnchors) {
    out.push({ kind: "check", check: "broken_link", url, subject: `${path}${a.href}`, title: `The link "${a.text || a.href}" on ${path} goes nowhere`, detail: `It points at ${a.href}, and nothing on the page has that id, so pressing it does nothing.`, severity: "minor" });
  }
  if (facts.passwordInUrl) {
    out.push({ kind: "check", check: "setting", url, subject: "password-get", title: `The form on ${path} would put the password in the address`, detail: `Its method is GET, so if its script doesn't run, the password lands in the address bar, the browser's history and the server's logs. Use method="post".`, severity: "major" });
  }
  return out;
}

const NOT_FOUND = /\b(404|page (could ?n.t be|can.?t be|was not|not) found|page does ?n.t exist|page you.{0,30}(does ?n.t exist|not find))\b/i;
/** A page that says it doesn't exist, whatever its status code. */
export const saysNotFound = (title: string, facts: Pick<PageFacts, "heading" | "words">) => facts.words < 150 && (NOT_FOUND.test(title) || NOT_FOUND.test(facts.heading));

const SESSION_COOKIE = /(^|[-_.])(sess(ion)?(id)?|sid|auth|token|jwt|access|refresh)([-_.]|$)|session|auth-token/i;
/** Named like one, but no way in: form protection, where to go after signing in, and what payment and analytics scripts keep. */
const OTHER_COOKIE = /csrf|xsrf|callback-url|code-verifier|^(__stripe_|_hj|ai_session|intercom|optimizely|crisp)/i;
export const isSessionCookie = (name: string) => SESSION_COOKIE.test(name) && !OTHER_COOKIE.test(name);

export interface CookieFacts {
  name: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: string;
}

/** Settings of the site as a whole, from its cookies and the headers of its first page. */
export function settingChecks(o: { url: string; headers: Record<string, string>; cookies: CookieFacts[]; missingPage?: { status: number; body: string } }): Check[] {
  const out: Check[] = [];
  const setting = (subject: string, title: string, detail: string, severity?: Check["severity"]) => out.push({ kind: "check", check: "setting", url: o.url, subject, title, detail, ...(severity ? { severity } : {}) });
  const session = o.cookies.filter((c) => isSessionCookie(c.name));
  const readable = session.filter((c) => !c.httpOnly).map((c) => c.name);
  if (readable.length) {
    setting("cookie-httponly", `Scripts can read the sign-in cookie`, `${some(readable)} ${readable.length === 1 ? "is" : "are"} set without HttpOnly, so any script that gets onto a page (a browser extension's, an injected one) can take the session. Some sign-in libraries need it readable (Supabase's browser client does); otherwise set HttpOnly.`);
  }
  if (o.url.startsWith("https:")) {
    const open = session.filter((c) => !c.secure).map((c) => c.name);
    if (open.length) setting("cookie-secure", `The sign-in cookie may travel unencrypted`, `${some(open)} ${open.length === 1 ? "is" : "are"} set without Secure, so a plain http:// request sends it in the clear.`);
  }
  const missing: string[] = [];
  if (!o.headers["x-frame-options"] && !/frame-ancestors/i.test(o.headers["content-security-policy"] ?? "")) missing.push("X-Frame-Options or a frame-ancestors policy (another site can show the app inside its own page and trick people into pressing its buttons)");
  if (!o.headers["x-content-type-options"]) missing.push("X-Content-Type-Options: nosniff");
  if (missing.length) setting("headers", `Security headers are missing`, `The first page comes without ${missing.join(", and without ")}. The live site's hosting may add them; check there before changing the app.`);
  if (o.missingPage) {
    if (/\bat .{0,200}\.[cm]?[jt]sx?:\d+|Traceback \(most recent call last\)|\bin \/[\w/.-]+\.(php|py|rb) (on )?line \d+/i.test(o.missingPage.body)) {
      setting("stack-trace", `Error pages show the app's code paths`, `An address that doesn't exist answers with a stack trace. On the live site that tells an attacker how the app is built; show a plain error page there.`);
    }
    if (o.missingPage.status < 400) {
      setting("soft-404", `Addresses that don't exist answer "200 OK"`, `A made-up address got status ${o.missingPage.status} instead of 404, so search engines keep dead pages and monitoring doesn't see broken links. Apps that run in the browser often do this; it matters most for public pages.`);
    }
  }
  return out;
}

const linesOf = (text: string) => new Set(text.split("\n").map((l) => l.trim()).filter((l) => l.length > 1));

/** Whether a stranger's look at a page shows most of what the signed-in agent saw there. */
export function showsTheSame(signedIn: string, signedOut: string): boolean {
  const a = linesOf(signedIn);
  const b = linesOf(signedOut);
  if (a.size < 4) return false;
  const shared = [...a].filter((l) => b.has(l)).length;
  return shared / a.size >= 0.6;
}
