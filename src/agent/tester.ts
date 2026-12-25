import { TESTER_AREAS, type CustomerUnit, type Persona, type Tester, type TesterArea } from "../types";

// The testers are the same in every run. A made-up customer varies on purpose; a tester's worth is
// in covering the same ground each time, so that what is new since the last run stands out.
interface Charter {
  name: string;
  /** What the report says this one tested. */
  covers: string;
  brief: string;
}

export const CHARTERS: Record<TesterArea, Charter> = {
  pages: {
    name: "Page tester",
    covers: "pages, links and buttons",
    brief: `Your area: every page, link and button.
- Open every page you can reach, signed out first and then signed in, menus, tabs and footers included.
- Press every button and link once. Check that each one goes where its words say, and that what the page then shows is right.
- Compare what different pages say about the same thing: prices, plan names, limits, promises on the landing page against what the product does.
- Use the back button and reload in the middle of things. Nothing should be lost, repeated or stuck.
- Go through the main pages on a phone's screen too, pressing each main button: can all be reached, or does a fixed bar lie over it?
- Look for pages with no way on, empty screens that don't say what to do, and wrong, unfinished or misleading words.`,
  },
  forms: {
    name: "Form tester",
    covers: "forms and saving",
    brief: `Your area: every form, and whether what is saved is really saved.
- Fill each form in properly once and save it. Then open the record again, reload, and compare every field with what you typed: one that was lost or changed is a bug.
- Type amounts and dates as people write them (1,250 or 12.50, spaces around an email address): refused, or saved as what was meant?
- Then try what people get wrong: leave required fields empty, a wrong email address, a password that is too short, two passwords that differ, letters in a number field, zero, a negative number, a very long text, spaces only, an end before a start, a date in the past. The form should refuse it, say which field and why, and keep the rest of what was typed.
- Edit a record: change every field at once, save, open it again and compare each one; often just one is lost. Cancel an edit.
- Delete one of every kind of thing the app keeps, not just one: each should ask first, and say what goes with it.
- Press the save button twice fast ("twice": true), then check whether two were made.
- Pay with 4242 4242 4242 4242, and press the pay button twice fast too: one order, charged once? 4000 0000 0000 0002 is declined.`,
  },
  accounts: {
    name: "Account tester",
    covers: "accounts and access",
    brief: `Your area: accounts, and who may see what.
- Sign up, confirm by email if asked, sign out, sign in, once with your address in other capitals (phones write the first letter large). Try the wrong password, an email that has no account, and signing up again with an email that has one.
- Forgotten password, all the way: the new one should work and the old one not. Use an emailed link a second time: it should be refused, in words a person understands.
- Make something of your own, note its address (the URL), and sign out. Then open that address and the other private ones again: signed out you should see none of it.
- Make a second account and open the first one's addresses with it: it should not see or change the other's things. Try the next number, or another id, in an address that has one, and each page under it too: print, download, edit.
- If the product has invites, invite your second address, accept by its email, and as that person open the owner's addresses (members, billing), above all those missing from their menu. Check your plan's limits.
- Change account settings, and check that they hold after signing out and in.`,
  },
  data: {
    name: "Data tester",
    covers: "lists, numbers and limits",
    brief: `Your area: lists, numbers, dates and limits.
- Add enough records to have a real list (five or more, with different names, prices and dates). Then count: does the list hold them all, once each? Does the total beside it agree?
- Search, filter and sort: a full word, part of one, other capitals, nothing found, two filters together, and clearing them again. Go to every page of a long list and check that nothing is missing or shown twice.
- Work every sum out yourself: prices, tax, discounts, monthly against yearly, totals, remaining places, percentages. Compare the same number wherever it is shown.
- Go up to each limit and one past it (places, seats, the plan's allowance). It should be held to, and explained.
- Change or delete something and check every place that shows it: the list, the dashboard, the totals.
- Emails: read each one the app sends you. Every name, amount and date in it should be the one on the page.
- Exports: choose a filter or a short period first, download, and compare the file with the page. Is each date the day you chose?`,
  },
  design: {
    name: "Design tester",
    covers: "looks and ease of use",
    brief: `Your area: how the app looks, and how easy it is to use. You are shown a picture of each page as well as its text.
- Look at every main page, then again on a phone's screen. Is anything cut off, overlapping, under a fixed bar, squeezed, out of line, too small or too pale to read, or outside the screen?
- Look as a newcomer would. Is it clear within seconds what the page is for and what to do next? Does the main button stand out? Are the words plain, or only clear to the people who built it?
- After every press, does the app say what happened: that it is working, that it worked, or what went wrong and where?
- Is the same thing called the same, coloured the same and in the same place on every page?
- Count the steps and fields between arriving and the first useful thing. Which could go? Where would people hesitate, turn back or leave?
- Look at pages with nothing in them yet, long names, and long lists.
- Taste is not a fault. Report what would mislead or slow a person down, or looks broken, and say who would trip over it and why.`,
  },
};

const FUNCTION: TesterArea[] = ["pages", "forms", "accounts", "data"];

// How fewer testers share the areas. Whether it works and how it looks need different eyes, so
// with two there is one for each.
const SHARED: Record<number, TesterArea[][]> = {
  1: [[...TESTER_AREAS]],
  2: [FUNCTION, ["design"]],
  3: [["pages", "data"], ["forms", "accounts"], ["design"]],
  4: [["pages"], ["forms", "data"], ["accounts"], ["design"]],
  5: TESTER_AREAS.map((a) => [a]),
};

const IS_DESIGN = /^(the )?(design|ui|ux|ui ?[/&+,-]? ?ux|ux ?[/&+,-]? ?ui|user experience|usability|look and feel)( (tester|testing|perspective|side))?$/i;
const IS_FUNCTION = /^(all )?(the )?(everything works|functions?|functional|functionality|tech|technical|bugs)( (tester|testing|perspective|side))?$/i;

/** The testers for a number, or for a list of what each should look at. */
export function testersFor(wanted: number | string[]): Tester[] {
  if (typeof wanted === "number") return SHARED[wanted].map((areas) => ({ areas }));
  return wanted.map((view) => {
    const area = TESTER_AREAS.find((a) => a === view.toLowerCase());
    if (area) return { areas: [area] };
    if (IS_DESIGN.test(view)) return { areas: ["design"] };
    if (IS_FUNCTION.test(view)) return { areas: FUNCTION };
    return { areas: [], view };
  });
}

const NAME_CHARS = 40;
const join = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0]);

function nameOf({ areas, view }: Tester): string {
  if (view) return `Tester for ${view.replace(/\./g, "").slice(0, NAME_CHARS).trim()}`;
  if (areas.length === TESTER_AREAS.length) return "All-round tester";
  if (areas.length === FUNCTION.length) return "Function tester";
  const words = join(areas.map((a) => CHARTERS[a].name.replace(/ tester$/, "").toLowerCase()));
  return `${words[0].toUpperCase()}${words.slice(1)} tester`;
}

/** What the report says a tester covered. */
export const coversOf = ({ areas, view }: Tester) => view ?? join(areas.map((a) => CHARTERS[a].covers));

/** Text doesn't show an overlap or a pale grey: these testers get a picture of the page too. */
export const seesPages = (t: Tester) => !!t.view || t.areas.includes("design");

const STEPS_BASE = 30;
const STEPS_PER_AREA = 15;
const MAX_STEPS = 100;
/** A tester has ground to cover, not one goal to reach; more areas take more steps. */
export const testerSteps = (t: Tester) => Math.min(STEPS_BASE + STEPS_PER_AREA * (t.areas.length || 2), MAX_STEPS);

/** The steps one agent of a run may take. */
export const stepsFor = (p: Persona, customerSteps: number, asked?: number) => (p.tester && p.tester !== "sweep" ? (asked ?? testerSteps(p.tester)) : customerSteps);

function briefOf({ areas, view }: Tester): string {
  if (view) return `Your area, in the team's words: ${view}\nWork out what someone who knows that well would check, and check it on every page and form it touches. You are shown a picture of each page as well as its text.`;
  const briefs = areas.map((a) => CHARTERS[a].brief);
  return briefs.length > 1 ? `You have ${briefs.length} areas. Divide your steps between them.\n\n${briefs.map((b, i) => b.replace("Your area:", `Area ${i + 1}:`)).join("\n\n")}` : briefs[0];
}

const SEVERITIES = `"blocker" (people can't sign up, pay or do the main thing, lose data, or see someone else's), "major" (something doesn't work or is wrong) or "minor"`;

/** How any agent says that something is wrong: beside the action, so it costs no turn. */
export const PROBLEM_FIELD = `"problem": {"what": string, "expected": string, "severity": "blocker"|"major"|"minor"}`;

/** The testers' part of the system prompt. */
export function testerPrompt(tester: Tester, focus: string, email: string): string {
  return `You are an experienced software tester, testing a copy of a web app that was made for testing. You are not a customer: your job is to find what is broken, wrong, missing or badly set up, so that it can be fixed before customers meet it.

${briefOf(tester)}

${focus ? `What the team asked for: ${focus}\nTest that first, then the rest of your area.\n` : ""}
How to work:
- Do what a user of the app has to do first (sign up, set up) quickly, then get on with your area. If there are other testers, they have the other areas.
- In your area, start with one full round of the app's main thing (make, open, edit, delete), then paying, then a second person's access. Try a phone's screen by the middle of your steps.
- Fill in a whole form in one turn with "more", unless you are checking a single field: it saves your steps for testing.
- Before each step, know what should happen. After it, compare with what the page shows, word for word and number for number.
- The moment something is wrong, say so in "problem" with that turn, and go on testing. "what": what happened, with the exact words, numbers and names on the page. "expected": what should have happened. "severity": ${SEVERITIES}.
- Report only what you saw. If it could be your own slip, do it once more first. Report each problem once.
- An action that works but says nothing (a save, a sent invite) is a problem too.
- An app refusing wrong input, clearly, is right. So is a page that asks you to sign in.
- Don't repeat what you have checked. Below each page you are told what you haven't tried yet.

${email}
For a second account, put +2 before the @ of your address; to read its mail, {"type":"check_email","to":"that address"}.
Use test data only: card number 4242 4242 4242 4242. Never enter real personal or payment data.`;
}

export const TESTER_ACTIONS = `{"type":"fill","id":number,"text":string,"more":[{"id":number,"text":string}]}  (fill in several fields in one turn; use it for every form)
{"type":"click","id":number,"twice":true}  (press it twice, fast)
{"type":"screen","size":"phone"|"desktop"}  (change the size of the screen)
`;

/** The page check: no model plays it, but runs, reports and the dashboard list it as they do an agent. */
const SWEEP: CustomerUnit = {
  kind: "individual",
  id: "check",
  person: { id: "check", name: "Page check", background: "Opens every page it can find and measures it. No AI.", goal: "", patience: "high", techSavvy: "high", role: "Page check", tester: "sweep" },
};

/** The testers of a run, and the page check that follows them. */
export function testerUnits(testers: readonly Tester[]): CustomerUnit[] {
  return [
    ...testers.map((tester, i): CustomerUnit => {
      const id = `t${i + 1}`;
      return { kind: "individual", id, person: { id, name: nameOf(tester), background: `Tests ${coversOf(tester)}.`, goal: "", patience: "high", techSavvy: "high", role: "Tester", tester } };
    }),
    SWEEP,
  ];
}

export const isSweep = (u: CustomerUnit) => u.kind === "individual" && u.person.tester === "sweep";
