import { testersFor } from "../agent/tester";
import { peopleOf } from "../persona/people";
import { RUN_AS, TESTER_AREAS, type CustomerUnit, type RunAs, type Tester } from "../types";

/** With testers beside them, customers of a few different kinds; on their own, the tier's number. */
const CUSTOMERS_BESIDE_TESTERS = 5;
const DEFAULT_TESTERS = 2;
export const MAX_TESTERS = 10;
/**
 * Steps a customer may take. Four of five who signed up, set up a studio, planned a week of classes
 * and booked someone in needed 26 to 28, and the fifth ran out at 30, two fields short (2026-12-25).
 */
export const CUSTOMER_STEPS = 40;

/** Who to send, as the settings say it: a number, or a description of each one. */
export interface CrewWish {
  as?: unknown;
  customers?: unknown;
  /** The older name for customers. */
  agents?: unknown;
  testers?: unknown;
  goal?: unknown;
  icp?: unknown;
  tier?: unknown;
  unit?: unknown;
}

export interface Crew {
  as: RunAs;
  /** One description per customer, when they were described. */
  profiles: string[];
  /** How many customers, when that was said or follows; otherwise the tier decides. */
  customers?: number;
  testers: Tester[];
  /** They are an earlier run's people, so nobody has to be made up. */
  earlier?: true;
}

export const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** 5, "5", ["5"] (a flag) or ["looks for a job in finance", …]. */
function numberOrList(value: unknown, name: string): { count?: number; list: string[] } {
  if (value === undefined || value === null) return { list: [] };
  const items = (Array.isArray(value) ? value : [value]).map((v) => String(v).replace(/\s+/g, " ").trim()).filter(Boolean);
  if (!items.length) return { list: [] };
  if (items.length > 1 || !/^-?[\d.]+$/.test(items[0])) return { count: items.length, list: items };
  const count = Number(items[0]);
  if (!Number.isInteger(count) || count < 1) throw new Error(`${name} should be a whole number, 1 or more, or a list that describes each one (got "${items[0]}").`);
  return { count, list: [] };
}

/** Who a run sends, or an error in words that say what to give. */
export function crewFor(w: CrewWish): Crew {
  const name = w.customers === undefined && w.agents !== undefined ? "agents" : "customers";
  const customers = numberOrList(w.customers ?? w.agents, name);
  const testers = numberOrList(w.testers, "testers");
  // Naming testers asks for them; customers come too when there is something for them to do.
  const as = w.as ?? (testers.count ? (customers.count || (text(w.goal) && text(w.icp)) ? "both" : "tester") : "customer");
  if (!(RUN_AS as readonly unknown[]).includes(as)) throw new Error(`as should be ${RUN_AS.join(", ")} (got "${as}").`);
  // Nobody who was asked for is dropped without a word.
  if (as === "tester" && customers.count) throw new Error(`as is "tester", which sends no customers, but ${name} is set too. Use "both", or leave ${name} out.`);
  if (as === "customer" && testers.count) throw new Error(`as is "customer", which sends no testers, but testers is set too. Use "both", or leave testers out.`);
  if (testers.list.length > MAX_TESTERS) throw new Error(`A run takes at most ${MAX_TESTERS} testers (got ${testers.list.length}).`);
  if (!testers.list.length && (testers.count ?? 0) > TESTER_AREAS.length) {
    throw new Error(`Testers share ${TESTER_AREAS.length} areas (${TESTER_AREAS.join(", ")}), so a number goes up to ${TESTER_AREAS.length}. For more, list what each one should look at.`);
  }
  const wantCustomers = as !== "tester";
  // A tier, or businesses, say the run's size another way.
  const sized = !!w.tier || w.unit === "business";
  return {
    as: as as RunAs,
    profiles: wantCustomers ? customers.list : [],
    customers: wantCustomers ? (customers.count ?? (as === "both" && !sized ? CUSTOMERS_BESIDE_TESTERS : undefined)) : 0,
    testers: as === "customer" ? [] : testersFor(testers.list.length ? testers.list : (testers.count ?? DEFAULT_TESTERS)),
  };
}

/** Who an earlier run's people are: they say themselves whether it sent customers, testers or both. */
export function crewOf(units: CustomerUnit[]): Crew {
  const people = peopleOf(units);
  const customers = people.filter((p) => !p.tester);
  const as = customers.length === people.length ? "customer" : customers.length ? "both" : "tester";
  return { as, profiles: customers.flatMap((p) => (p.profile ? [p.profile] : [])), testers: [], earlier: true };
}

const NEEDED = {
  url: "url (where the test copy of the app runs)",
  goal: "goal (what the customers try to do; not needed with a list of customers that says what each one wants)",
  icp: "icp (who the customers are, or a list of customers that describes each one)",
};
type Needed = keyof typeof NEEDED;

/** What a run with these people still has to be told. */
export function missingSettings(crew: Crew, given: Partial<Record<Needed | "evaluators", unknown>>): Needed[] {
  const known = crew.as === "tester" || crew.profiles.length > 0;
  // The buyers who judge the pages afterwards are made up from the icp, or the descriptions.
  const buyers = Number(given.evaluators ?? 0) > 0 && !buyersOf(crew);
  const needs: Record<Needed, boolean> = { url: true, goal: !known, icp: (!known && !crew.earlier) || buyers };
  return (Object.keys(needs) as Needed[]).filter((k) => needs[k] && !text(given[k]));
}

export const inWords = (missing: Needed[]) => missing.map((k) => NEEDED[k]).join(", ");

/** Who the evaluators should be like: the icp, or the customers as they were described. */
export const buyersOf = (crew: Crew, icp?: string) => text(icp) ?? text(crew.profiles.join("; "));
