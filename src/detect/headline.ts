const MAX_CHARS = 160;
/** Shorter than this, a sentence cut at a comma leaves out more than one cut between words. */
const MIN_CLAUSE = 110;
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|vs|approx|incl|mr|mrs|ms|dr|st|nr)\.$/i;
/** "No." before a code that has a number in it: "Invoice No. A12". */
const NUMBER = /\bno\.$/i;
const CODE = /^\s+[\p{L}-]*\d/u;
/** What follows the end of a sentence: a capital, or a letter of a script without them, perhaps in quotes. */
const NEXT_SENTENCE = /^\s+["'“‘([]?[\p{Lu}\p{Lo}]/u;
/** Where a long sentence can stop: at a comma or the like, or before a joining word. */
const CLAUSE_END = /^(?:[,;:]\s|\s[-–—]\s|\s(?:and|but|while|although|because|so|which)\s)/;
const CLOSES: Record<string, string> = { '"': '"', "'": "'", "“": "”", "‘": "’", "(": ")", "[": "]" };

/** For each character, whether it is outside quotes and brackets; the mark that closes them is. */
function outside(text: string): boolean[] {
  const open: string[] = [];
  return [...Array(text.length).keys()].map((i) => {
    const c = text[i];
    // The ' in "can't" and the " in 5" are neither: a quote opens after a space and closes before one.
    if (open.length && c === open.at(-1) && !(c === "'" && /[\p{L}\p{N}]/u.test(text[i + 1] ?? ""))) open.pop();
    else if (CLOSES[c] && (!/["']/.test(c) || /^$|[\s([“‘"']/.test(text[i - 1] ?? ""))) open.push(CLOSES[c]);
    return open.length === 0;
  });
}

/** A text's sentences. A full stop inside a quote or after "e.g." ends none. */
export function sentences(text: string): string[] {
  const flat = text.replace(/\s+/g, " ").trim();
  const out = outside(flat);
  const parts: string[] = [];
  let from = 0;
  for (let i = 0; i < flat.length; i++) {
    if (!out[i] || !/^[.!?؟]["'”’]?$/.test(/["'”’]/.test(flat[i]) ? flat.slice(i - 1, i + 1) : flat[i])) continue;
    const upTo = flat.slice(from, i + 1);
    const rest = flat.slice(i + 1);
    if (!NEXT_SENTENCE.test(rest) || ABBREVIATION.test(upTo) || (NUMBER.test(upTo) && CODE.test(rest))) continue;
    parts.push(upTo.trim());
    from = i + 1;
  }
  return [...parts, flat.slice(from).trim()].filter(Boolean);
}

/** Without what is in brackets, brackets in brackets too. */
function withoutBrackets(text: string): string {
  const next = text.replace(/\s*\([^()]*\)/g, "");
  return next === text ? text : withoutBrackets(next);
}

/** The first sentence of what an agent wrote, short enough for a title. */
export function headline(text: string): string {
  const first = (sentences(text)[0] ?? "").replace(/\.$/, "");
  if (first.length <= MAX_CHARS) return first;
  const bare = withoutBrackets(first);
  if (bare.length <= MAX_CHARS) return bare;
  const out = outside(bare);
  for (let i = MAX_CHARS - 1; i >= MIN_CLAUSE; i--) if (out[i] && CLAUSE_END.test(bare.slice(i))) return `${bare.slice(0, i).replace(/[,;:]$/, "")}…`;
  const cut = bare.slice(0, MAX_CHARS);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), MIN_CLAUSE))}…`;
}
