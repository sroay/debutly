import { expect, it } from "vitest";
import { detectFindings } from "../../src/detect/findings";
import type { InteractiveElement, Session, Signal, Step } from "../../src/types";

const B = "http://app.test";
const visit = (index: number, path: string, ms: number, over: Partial<Step> = {}): Step => ({ index, observation: { url: B + path, title: "", text: "Page", elements: [] }, action: { type: "goto", path }, reasoning: "", signals: [], load: { url: B + path, ms }, ...over });
const session = (agentId: string, steps: Step[], over: Partial<Session> = {}): Session => ({ agentId, personaName: agentId, goal: "", steps, outcome: "success", outcomeNote: "", ...over });
const quick = [visit(1, "/items", 12), visit(2, "/people", 14), visit(3, "/team", 11)];

it("reports a page that is slow at every visit, under the limit for one visit (2026-12-25)", () => {
  const found = detectFindings([session("t1", [visit(0, "/reports", 4334), ...quick]), session("check", [visit(0, "/reports", 4319), ...quick], { tester: "sweep" })]);
  expect(found).toMatchObject([{ kind: "slow_load", severity: "minor", title: "/reports takes 4.3 s to load, every time", hitBy: ["t1", "check"], pagePath: "/reports" }]);
  expect(found[0].detail).toContain("Opened 2 times, it never came in under 4.3 s");
});

it("keeps quiet about a page seen once, slow only at first, slow for a slow connection, or in an app that is slow all over", () => {
  expect(detectFindings([session("t1", [visit(0, "/reports", 4300), ...quick])])).toEqual([]);
  expect(detectFindings([session("t1", [visit(0, "/reports", 4300), ...quick, visit(4, "/reports", 40)])])).toEqual([]);
  expect(detectFindings([session("p1", [visit(0, "/reports", 4300), ...quick, visit(4, "/reports", 4300)], { inclusion: "slow_connection" })])).toEqual([]);
  expect(detectFindings([session("t1", [visit(0, "/reports", 4300), visit(1, "/items", 3900), visit(2, "/people", 3700), visit(3, "/reports", 4300)])])).toEqual([]);
});

const field = { id: 1, role: "input:text", name: "Accession no.", tag: "input" } as InteractiveElement;
const refused: Signal = { kind: "http_error", status: 422, requestUrl: `${B}/items/new`, url: `${B}/items/new` };
const onForm = (index: number, text: string, over: Partial<Step> = {}): Step => ({ index, observation: { url: `${B}/items/new`, title: "", text, elements: [field] }, action: { type: "click", id: 2 }, reasoning: "", signals: [], ...over });

it("takes a form that comes back saying what is missing for the app at work", () => {
  expect(detectFindings([session("p1", [onForm(0, "Add an item", { signals: [refused] }), onForm(1, "Add an item\nAccession no. is required.")])])).toEqual([]);
});

it("still reports a refusal that says nothing, or one of Arabic input", () => {
  expect(detectFindings([session("p1", [onForm(0, "Add an item", { signals: [refused] }), onForm(1, "Add an item")])])).toHaveLength(1);
  const typed = onForm(0, "Add an item", { action: { type: "fill", id: 3, text: "ignored", more: [{ id: 1, text: "٠٥٠١٢٣" }] } });
  expect(detectFindings([session("p1", [typed, onForm(1, "Add an item", { signals: [refused] }), onForm(2, "Add an item\nEnter a number.")])])[0].detail).toContain("Arabic");
});
