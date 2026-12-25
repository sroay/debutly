import { expect, it } from "vitest";
import { saidOtherControl } from "../../src/agent/intent";
import type { InteractiveElement, Observation } from "../../src/types";

const el = (id: number, role: string, name: string, extra: Partial<InteractiveElement> = {}): InteractiveElement => ({ id, role, name, tag: role, ...extra });
const page = (elements: InteractiveElement[]): Observation => ({ url: "http://a.test/onboarding", title: "", text: "", elements });

// An onboarding step: the product's logo first, then the step's own controls.
const alerts = page([el(0, "link", "Acme"), el(1, "button", "Email alerts Get notified of hiring changes"), el(2, "button", "Back"), el(3, "button", "Complete setup")]);

it("notices words about one control and an action on another (2026-10-25)", () => {
  expect(saidOtherControl("I need to set up alerts, so I will click the button for email alerts.", { type: "click", id: 0 }, alerts)).toEqual(["Email alerts Get notified of hiring changes"]);
  const purpose = page([el(0, "link", "Acme"), el(3, "button", "Competitor"), el(4, "button", "Investment Target")]);
  expect(saidOtherControl("Since my goal is to monitor competitors, I must select 'Competitor' from the tracking purposes.", { type: "click", id: 0 }, purpose)).toEqual(["Competitor"]);
});

it("lets an action that matches its words, or a control without a name, through", () => {
  expect(saidOtherControl("I will click the button for email alerts.", { type: "click", id: 1 }, alerts)).toBeUndefined();
  expect(saidOtherControl("Everything is set, so I'll press Complete setup.", { type: "click", id: 3 }, alerts)).toBeUndefined();
  // Nothing on the page is named in its words: nothing to compare.
  expect(saidOtherControl("Let me go back to the start.", { type: "click", id: 0 }, alerts)).toBeUndefined();
  const icon = page([el(0, "button", "", { icon: "menu" }), el(1, "link", "Settings")]);
  expect(saidOtherControl("I'll open the menu to find Settings.", { type: "click", id: 0 }, icon)).toBeUndefined();
  // Typing what it says into a field.
  const form = page([el(0, "input:text", "Company name"), el(1, "button", "Continue")]);
  expect(saidOtherControl("I'll type RidgePoint Creative, then Continue.", { type: "fill", id: 0, text: "RidgePoint Creative" }, form)).toBeUndefined();
});

it("goes by the names a screen reader announces for the screen-reader agent", () => {
  const p = page([el(0, "button", "", { ax: { name: "Close dialog", role: "button", hidden: false } }), el(1, "button", "Save", { ax: { name: "Save", role: "button", hidden: false } })]);
  expect(saidOtherControl("I'll save my changes with Save.", { type: "click", id: 0 }, p, true)).toEqual(["Save"]);
});

it("knows the control it chose by its name in any capitals, and doesn't ask about the ones just done", () => {
  const signup = page([el(0, "input:text", "Name"), el(1, "input:email", "Email"), el(2, "input:password", "Password *"), el(3, "button", "Sign up")]);
  expect(saidOtherControl("Email is in. Now the password", { type: "fill", id: 2, text: "Str0ng!pass" }, signup)).toBeUndefined();
  expect(saidOtherControl("Name is done, next my email.", { type: "fill", id: 1, text: "a@b.test" }, signup)).toBeUndefined();
  const record = page([el(0, "input:text", "Class name"), el(1, "select", "Type"), el(2, "select", "Instructor"), el(3, "input:date", "Date"), el(4, "input:time", "Ends")]);
  expect(saidOtherControl("Instructor is set. Next the date", { type: "fill", id: 3, text: "2027-01-10" }, record)).toBeUndefined();
  expect(saidOtherControl("Class name and Type are filled in; now the instructor.", { type: "fill", id: 2, text: "Mia" }, record)).toBeUndefined();
  expect(saidOtherControl("Date is right. Now the end time.", { type: "fill", id: 4, text: "10:00" }, record)).toBeUndefined();
});

it("still asks when the chosen control isn't in its words, or only as part of another word", () => {
  const signup = page([el(0, "input:text", "Name"), el(1, "input:email", "Email"), el(2, "input:password", "Password")]);
  expect(saidOtherControl("Now I'll type my Email.", { type: "fill", id: 2, text: "x@y.test " }, signup)).toEqual(["Email"]);
  expect(saidOtherControl("I'll put the username under Email.", { type: "fill", id: 0, text: "dana" }, signup)).toEqual(["Email"]);
});

it("knows a field by a word of its label, unless the control it named has that word too", () => {
  const fill = (words: string, other: string, chosen: string) => saidOtherControl(words, { type: "fill", id: 1, text: "zz" }, page([el(0, "input:text", other), el(1, "input:text", chosen)]));
  for (const chosen of ["Work email", "Email address"]) expect(fill("Name is in. Now the email.", "Name", chosen)).toBeUndefined();
  for (const chosen of ["Your password", "Password (8+ characters)", "Confirm password"]) expect(fill("Email is in. Next the password.", "Email", chosen)).toBeUndefined();
  expect(fill("Instructor is set. Next the date.", "Instructor", "Start date")).toBeUndefined();
  expect(fill("Now the Last name.", "Last name", "First name")).toEqual(["Last name"]);
  expect(fill("Now the Email.", "Email", "Your password")).toEqual(["Email"]);
  // Only the word that says what the field is for counts.
  expect(fill("First, I'll enter my Email.", "Email", "First name")).toEqual(["Email"]);
  expect(fill("I'll enter the Email now.", "Email", "Enter your password")).toEqual(["Email"]);
  expect(fill("Now the Email, with your test address.", "Email", "Your company")).toEqual(["Email"]);
  expect(fill("Type the Company here.", "Company", "Type here to search")).toEqual(["Company"]);
});
