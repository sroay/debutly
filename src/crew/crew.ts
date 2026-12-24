import { testersFor } from "../agent/tester";
import { RUN_AS, TESTER_AREAS, type RunAs, type Tester } from "../types";

/** With testers beside them, customers of a few different kinds; on their own, the tier's number. */
const CUSTOMERS_BESIDE_TESTERS = 5;
const DEFAULT_TESTERS = 2;
export const MAX_TESTERS = 10;

/** Who to send, as asked: a number, or a description of each one. */
export interface CrewWish {
  as?: unknown;
  customers?: unknown;
  testers?: unknown;
  goal?: string;
  icp?: string;
  /** The run's size was chosen another way (a tier). */
  sized?: boolean;
}

export interface Crew {
  as: RunAs;
  /** One description per customer, when they were described. */
  profiles: string[];
  /** How many customers, when that was said or follows; otherwise the tier decides. */
  customers?: number;
  testers: Tester[];
}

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
  const customers = numberOrList(w.customers, "customers");
  const testers = numberOrList(w.testers, "testers");
  // Naming testers asks for them; customers come too when there is something for them to do.
  const as = w.as ?? (testers.count ? (customers.list.length || (w.goal && (w.icp || customers.count)) ? "both" : "tester") : "customer");
  if (!(RUN_AS as readonly unknown[]).includes(as)) throw new Error(`as should be ${RUN_AS.join(", ")} (got "${as}").`);
  if (testers.list.length > MAX_TESTERS) throw new Error(`A run takes at most ${MAX_TESTERS} testers (got ${testers.list.length}).`);
  if (!testers.list.length && (testers.count ?? 0) > TESTER_AREAS.length) {
    throw new Error(`Testers share ${TESTER_AREAS.length} areas (${TESTER_AREAS.join(", ")}), so a number goes up to ${TESTER_AREAS.length}. For more, list what each one should look at.`);
  }
  const wantCustomers = as !== "tester";
  return {
    as: as as RunAs,
    profiles: wantCustomers ? customers.list : [],
    customers: wantCustomers ? (customers.count ?? (as === "both" && !w.sized ? CUSTOMERS_BESIDE_TESTERS : undefined)) : 0,
    testers: as === "customer" ? [] : testersFor(testers.list.length ? testers.list : (testers.count ?? DEFAULT_TESTERS)),
  };
}
