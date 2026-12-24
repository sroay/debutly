import { looksLikeProduction } from "../doctor";

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** The parts of a page title: "Pricing | Lumen" is "pricing" and "lumen". */
const parts = (title: string) => title.split(/\s+[|–—·:-]\s+|:\s+/).map(norm).filter((p) => p.length >= 4);

/** acme for www.acme.com and app.acme.co.uk. */
function registeredName(host: string): string {
  const labels = host.toLowerCase().split(".");
  if (labels.length < 2) return "";
  const twoPart = labels.length > 2 && labels.at(-1)!.length === 2 && /^(co|com|org|net|gov|ac|edu)$/.test(labels.at(-2)!);
  return norm(labels.at(twoPart ? -3 : -2) ?? "");
}

/**
 * Whether a page outside the test copy is the same product's live site: it has the title of a page
 * of the copy, or its domain is a name the copy gives itself in its titles. The links of one test
 * copy led to the real site, where customers would have signed up (2026-12-24). A payment page or a
 * sign-in service is neither, and agents may use those.
 */
export function isLiveSiteOf(url: string, title: string, copyTitles: Iterable<string>): boolean {
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol) || !looksLikeProduction(url)) return false;
  const titles = [...copyTitles].filter((t) => t.trim());
  if (title.trim() && titles.some((t) => norm(t) === norm(title) && norm(t).length >= 4)) return true;
  const name = registeredName(new URL(url).hostname);
  return name.length >= 4 && titles.some((t) => parts(t).includes(name));
}
