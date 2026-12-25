import { looksLikeProduction } from "../doctor";

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** The parts of a page title: "Pricing | Lumen" is "pricing" and "lumen". */
const parts = (title: string) => title.split(/\s+[|–—·:-]\s+|:\s+/).map(norm).filter((p) => p.length >= 4);

// Everyone's apps share these domains: in acme.vercel.app the name is "acme".
const HOSTING = /\.(vercel\.app|netlify\.app|pages\.dev|web\.app|fly\.dev|onrender\.com|herokuapp\.com|github\.io)$/;

/** acme and www for www.acme.com, acme and app for app.acme.co.uk. */
function hostParts(host: string): { registered: string; under: string } {
  const labels = host.toLowerCase().split(".");
  if (labels.length < 2) return { registered: "", under: "" };
  const twoPart = HOSTING.test(host) || (labels.length > 2 && labels.at(-1)!.length === 2 && /^(co|com|org|net|gov|ac|edu)$/.test(labels.at(-2)!));
  const at = labels.length - (twoPart ? 3 : 2);
  return { registered: labels[at], under: labels.slice(0, at).join(".") };
}

// Where people sign in or pay for the product, on its own domain (auth.acme.com) or a provider's.
// Test copies share these with the live site, and nothing behind sign-in is tested without them.
const SERVICE_HOST = /(^|[.-])(auth|login|signin|accounts?|sso|id|identity|idp|oauth|pay|payments|billing|buy|checkout)([.-]|$)/;
/** A request to sign in elsewhere (OAuth, OpenID, SAML) or to pay, wherever it is. */
const SERVICE_PATH = /\/(oauth2?|authorize|openid-connect|saml2?|sso|checkout|pay|payment)(\/|$)/i;
const SERVICE_QUERY = ["client_id", "redirect_uri", "SAMLRequest"];
/** The product's own sign-in page, or that of a service it uses. */
const SIGN_IN = /(^|[^a-z])(log|sign)[ _-]?(in|on|up)([^a-z]|$)/i;

/**
 * Whether a page outside the test copy is the same product's live site: its domain is a name the
 * copy gives itself in its titles, or its title is that of a page of the copy, product's name and
 * all. The links of one test copy led to the real site, where customers would have signed up
 * (2026-12-24). An address for signing in or paying is neither, and agents may use those; only on
 * the product's plain address (acme.com, www., app.) is a sign-in page the live site's own.
 */
export function isLiveSiteOf(url: string, title: string, copyTitles: Iterable<string>): boolean {
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol) || !looksLikeProduction(url)) return false;
  const { hostname, pathname, searchParams } = new URL(url);
  const { registered, under } = hostParts(hostname);
  if (SERVICE_HOST.test(under) || SERVICE_PATH.test(pathname) || SERVICE_QUERY.some((q) => searchParams.has(q))) return false;
  const signIn = SIGN_IN.test(pathname) || SIGN_IN.test(title);
  if (signIn && !/^(www|app)?$/.test(under)) return false;
  const copy = [...new Set(copyTitles)].map(parts);
  const own = parts(title);
  const domain = norm(registered);
  // The product's name is in the first page's title, or in most. Where a part of the first title
  // comes back in others, the rest of it is what that page is about: GitHub in "GitHub | Acme".
  const pagesWith = (p: string) => copy.filter((c) => c.includes(p)).length;
  const repeated = copy.flat().filter((p) => pagesWith(p) > 1);
  const most = Math.max(...repeated.map(pagesWith));
  const first = copy[0] ?? [];
  const names = [...(first.some((p) => repeated.includes(p)) ? [] : first), ...repeated.filter((p) => first.includes(p) || pagesWith(p) === most)];
  // acme.com; or getacme.com, when its title gives the name too. On a hosting platform a longer name
  // may be a preview of the copy, or its sign-in service.
  if (names.some((p) => p === domain || (!HOSTING.test(hostname) && domain.includes(p) && own.includes(p)))) return true;
  // On any other domain: the same title, with a name in it that other pages of the copy have too.
  const same = copy.some((c) => c.join("|") === own.join("|"));
  return !signIn && same && own.length > 1 && own.some((p) => names.includes(p) && pagesWith(p) > 1);
}
