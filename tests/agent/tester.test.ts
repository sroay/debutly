import { expect, it } from "vitest";
import { Coverage } from "../../src/agent/coverage";
import { testerPrompt, testersFor } from "../../src/agent/tester";
import type { InteractiveElement, Observation } from "../../src/types";

const promptFor = (view: string) => testerPrompt(testersFor([view])[0], "", "");

it("has testers plan for the faults that earlier ones walked past", () => {
  expect(promptFor("forms")).toMatch(/change every field/i);
  expect(promptFor("forms")).toMatch(/pay button twice/i);
  expect(promptFor("accounts")).toMatch(/second address/);
  expect(promptFor("accounts")).toMatch(/missing from their menu/);
  for (const area of ["pages", "design"]) expect(promptFor(area)).toMatch(/fixed bar/);
  for (const area of ["pages", "forms", "accounts", "data", "design", "security"]) {
    expect(promptFor(area)).toMatch(/by the middle of your steps/);
    expect(promptFor(area)).toMatch(/says nothing/);
  }
});

const link = (id: number, name: string, href: string): InteractiveElement => ({ id, role: "link", name, tag: "a", href });
const home: Observation = { url: "http://a.test/", title: "", text: "", elements: [link(0, "Billing", "/billing"), link(1, "Team", "/team"), link(2, "Admin", "/admin")] };

it("says plainly, from half its steps on, which linked pages a tester never opened", () => {
  const cover = new Coverage();
  cover.see(home);
  expect(cover.note(home, 4, 10)).toContain("Linked, but you haven't opened: /billing, /team, /admin.");
  const half = cover.note(home, 5, 10).split("\n").filter((l) => l.includes("/billing"));
  expect(half).toEqual(["You have used 5 of your 10 steps and never opened 3 pages you saw links to: /billing, /team, /admin. Open them next, those in your area first."]);
  // Nearly out of steps, it is told to finish instead.
  expect(cover.note(home, 8, 10)).not.toContain("Open them next");
});

it("doesn't send a tester again to a page it asked for and wasn't shown", () => {
  const cover = new Coverage();
  cover.see(home);
  cover.act(home, { type: "click", id: 2 }); // sent on to the sign-in page
  cover.act(home, { type: "goto", path: "/team?tab=1" });
  expect(cover.note(home, 5, 10)).toContain("never opened 1 page you saw a link to: /billing. Open it next.");
  // The report still says nobody opened them.
  expect(cover.unopened()).toEqual(["/billing", "/team", "/admin"]);
});
