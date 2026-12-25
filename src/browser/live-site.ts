import { looksLikeProduction } from "../doctor";

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** The parts of a page title: "Pricing | Lumen" is "pricing" and "lumen". */
const parts = (title: string) => title.split(/\s+[|–—·:-]\s+|:\s+/).map(norm).filter((p) => p.length >= 4);

/** acme and www for www.acme.com, acme and app for app.acme.co.uk. */
function hostParts(host: string): { registered: string; under: string } {
  const labels = host.toLowerCase().split(".");
  if (labels.length < 2) return { registered: "", under: "" };
  const twoPart = labels.length > 2 && labels.at(-1)!.length === 2 && /^(co|com|org|net|gov|ac|edu)$/.test(labels.at(-2)!);
  const at = labels.length - (twoPart ? 3 : 2);
  return { registered: labels[at], under: labels.slice(0, at).join(".") };
}

// Where people sign in or pay for the product, on its own domain (auth.acme.com) or a provider's.
// Test copies share these with the live site, and nothing behind sign-in is tested without them.
const SERVICE_HOST = /(^|[.-])(auth|login|signin|accounts|sso|id|identity|idp|oauth|pay|payments|checkout)([.-]|$)/;
// Providers whose page carries the product's own name, or its title.
const PROVIDER = /^(auth0|okta|oktapreview|workos|authkit|clerk|accounts|amazoncognito|microsoftonline|b2clogin|ciamlogin|onelogin|stytch|kinde|stripe|paypal)$/;
/** Titles that any site's page may have: the same one on two sites says nothing. */
const COMMON_TITLE = /^(sign ?in|log ?in|sign ?up|register|create (an |your )?account|check ?out|payment|home|welcome|dashboard|settings|loading|error|404|(404 )?(page )?not found|untitled)$/;

/**
 * Whether a page outside the test copy is the same product's live site: it has the title of a page
 * of the copy, or its domain is a name the copy gives itself in its titles. The links of one test
 * copy led to the real site, where customers would have signed up (2026-12-24). A payment page or a
 * sign-in service is neither, whatever its title, and agents may use those.
 */
export function isLiveSiteOf(url: string, title: string, copyTitles: Iterable<string>): boolean {
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol) || !looksLikeProduction(url)) return false;
  const { registered, under } = hostParts(new URL(url).hostname);
  if (SERVICE_HOST.test(under) || PROVIDER.test(registered)) return false;
  const titles = [...copyTitles].filter((t) => t.trim());
  const common = COMMON_TITLE.test(title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim());
  if (!common && titles.some((t) => norm(t) === norm(title) && norm(t).length >= 4)) return true;
  const name = norm(registered);
  return name.length >= 4 && titles.some((t) => parts(t).includes(name));
}
