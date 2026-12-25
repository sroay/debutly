import { readFile } from "node:fs/promises";
import type { CustomerUnit, Persona } from "../types";

/** Each run writes its people here, next to the report, so a later run can meet the same ones. */
export const PEOPLE_FILE = "people.json";

export interface EarlierRun {
  units: CustomerUnit[];
  /** What that run's customers tried to do ("" when each had a goal of their own); unknown for a file from an older version. */
  goal?: string;
}

/** What people.json holds. The goal goes with each unit, so that older versions can read it too. */
export const peopleFile = (units: CustomerUnit[], goal: string) => JSON.stringify(units.map((u) => ({ ...u, goal })), null, 2);

/**
 * The people of an earlier run, to run the same agents again: after a fix, whether it worked is
 * only clear with the same people, needs and languages. Generated afresh, a run had a different
 * crew every day (needs rotate daily), and two runs of one app could not be compared.
 */
export async function readPeople(path: string): Promise<EarlierRun> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch (err) {
    throw new Error(`${path} can't be read: ${err instanceof Error ? err.message : err}`);
  }
  const ok = (u: unknown) => {
    const unit = u as Partial<CustomerUnit> | null;
    if (!unit || typeof unit !== "object" || typeof unit.id !== "string") return false;
    if (unit.kind === "individual") return !!unit.person?.id;
    return unit.kind === "business" && !!unit.owner?.id && Array.isArray(unit.employees);
  };
  if (!Array.isArray(parsed) || !parsed.length || !parsed.every(ok)) {
    throw new Error(`${path} doesn't hold a run's people: use the ${PEOPLE_FILE} from an earlier run's report folder.`);
  }
  const units = (parsed as (CustomerUnit & { goal?: string })[]).map(({ goal: _, ...unit }) => unit as CustomerUnit);
  const { goal } = parsed[0] as { goal?: unknown };
  return { units, goal: typeof goal === "string" ? goal : undefined };
}

/** Everyone in the units, the page check left out: no one plays it. */
export const peopleOf = (units: CustomerUnit[]): Persona[] =>
  units.flatMap((u) => (u.kind === "individual" ? [u.person] : [u.owner, ...u.employees])).filter((p) => p.tester !== "sweep");

