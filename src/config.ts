import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Settings for `debutly run`, kept in the app's repo so a run needs no flags. */
export const CONFIG_FILE = "debutly.json";

// What debutly.json may set: the run's flags, camelCased. The store's address is a secret, so it
// comes from DEBUTLY_STORE_URL instead; where reports go and what started a run are per run.
const SETTINGS = [
  "as",
  "url",
  "goal",
  "icp",
  "unit",
  "tier",
  "customers",
  "testers",
  "agents",
  "employees",
  "maxCost",
  "inclusion",
  "maxSteps",
  "concurrency",
  "mailpit",
  "emailDomain",
  "sandboxOutbox",
  "app",
  "screenshotDays",
  "agentTokenCap",
  "agentMinutes",
  "evaluators",
  "languages",
] as const;

export type Setting = (typeof SETTINGS)[number];
export type DebutlyConfig = Partial<Record<Setting, string | number | boolean | string[]>> & { $schema?: string };

/** These may also be a list, one description each. */
const LISTS = ["customers", "testers"];

const flagOf = (setting: string) => `--${setting.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

/** The config file in `dir`, or undefined when there is none. */
export function readConfig(dir: string = process.cwd()): DebutlyConfig | undefined {
  const path = join(dir, CONFIG_FILE);
  if (!existsSync(path)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("it should hold one JSON object");
    return parsed as DebutlyConfig;
  } catch (err) {
    throw new Error(`${CONFIG_FILE} can't be read: ${err instanceof Error ? err.message : err}`);
  }
}

/** What a run was asked for, on the command line or by an assistant, about who goes. */
interface Asked {
  as?: unknown;
  customers?: unknown;
  testers?: unknown;
  /** An earlier run's people. */
  people?: unknown;
}

/**
 * The file's settings that still count beside what this run was asked for. Who goes is one
 * question in several settings, so asking for customers in a project set up for testers has to
 * change `as` too, or the customers would be dropped.
 */
export function besideAsked(config: DebutlyConfig, asked: Asked): DebutlyConfig {
  const file = { ...config };
  const drop = (...keys: Setting[]) => keys.forEach((k) => delete file[k]);
  // An earlier run's people say themselves who goes, and come with that run's goal.
  if (asked.people !== undefined) drop("as", "customers", "agents", "testers", "goal");
  if (asked.customers !== undefined || asked.as === "tester") drop("customers", "agents");
  if (asked.testers !== undefined || asked.as === "customer") drop("testers");
  if (asked.as !== undefined) drop("as");
  else if ((file.as === "tester" && asked.customers !== undefined) || (file.as === "customer" && asked.testers !== undefined)) file.as = "both";
  return file;
}

/** What the command line gives for a setting. */
function givenFor(setting: Setting, given: string[]): string | undefined {
  const flag = flagOf(setting);
  const at = given.findIndex((a) => a === flag || a.startsWith(`${flag}=`));
  return at < 0 ? undefined : given[at] === flag ? (given[at + 1] ?? "") : given[at].slice(flag.length + 1);
}

/** The config as command-line flags, leaving out what the command line gives itself. */
export function configArgs(config: DebutlyConfig, given: string[] = []): string[] {
  const args: string[] = [];
  const people = given.some((a) => a === "--people" || a.startsWith("--people=")) || undefined;
  const file = besideAsked(config, { as: givenFor("as", given), customers: givenFor("customers", given) ?? givenFor("agents", given), testers: givenFor("testers", given), people });
  for (const [key, value] of Object.entries(file)) {
    if (key === "$schema" || value === undefined || value === null) continue;
    if (!(SETTINGS as readonly string[]).includes(key)) {
      throw new Error(`${CONFIG_FILE}: "${key}" is not a setting. Settings: ${SETTINGS.join(", ")}.`);
    }
    if (givenFor(key as Setting, given) !== undefined) continue;
    if (Array.isArray(value) && LISTS.includes(key)) {
      for (const item of value) args.push(flagOf(key), String(item));
      continue;
    }
    if (typeof value === "object") throw new Error(`${CONFIG_FILE}: "${key}" should be text or a number.`);
    args.push(flagOf(key), key === "inclusion" && typeof value === "boolean" ? (value ? "on" : "off") : String(value));
  }
  return args;
}
