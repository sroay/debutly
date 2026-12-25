import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { besideAsked, configArgs, readConfig, type DebutlyConfig } from "../config";
import { resolveRunSize } from "../cost/tiers";
import { LOCAL_HOST } from "../doctor";
import { MailpitInbox } from "../inbox/mailpit";
import { generateUnits } from "../persona/generate";
import { testerUnits } from "../agent/tester";
import { CUSTOMER_STEPS, crewFor, crewOf, inWords, missingSettings, text } from "../crew/crew";
import { withDevices, withInclusion } from "../persona/inclusion";
import { peopleOf, type EarlierRun } from "../persona/people";
import { parseLanguages, withLanguages } from "../persona/language";
import { runSimulation, type SimulationResult } from "../run";
import { HttpSandboxOutbox } from "../sandbox/outbox";
import { RunCancelledError } from "../llm/types";
import type { CustomerUnit, Persona, RunAs, Session, Tester } from "../types";
import { Desk } from "./desk";

/** The name the run's own questions (who the customers are, how far one got) wait under. */
export const SETUP = "setup";

/** Each customer is an agent the assistant has to play, turn by turn, so a run is kept small. */
export const MAX_CUSTOMERS = 10;
const MAX_EMPLOYEES = 4;

/** What a run may be told; anything left out comes from debutly.json in the project folder. */
export interface HostRequest {
  /** Customers, testers or both. */
  as?: RunAs;
  /** How many testers, or what each one looks at. */
  testers?: number | string[];
  url?: string;
  goal?: string;
  icp?: string;
  /** How many, or who each one is. */
  customers?: number | string[];
  unit?: "individual" | "business";
  employees?: number;
  maxSteps?: number;
  inclusion?: boolean;
  languages?: string;
  mailpit?: string;
  /** An earlier run's people.json, to meet the same people again. */
  people?: string;
}

export interface HostSettings {
  as: RunAs;
  testers: Tester[];
  /** Who each customer is, when they were described. */
  profiles: string[];
  /** Steps each tester may take, when that was asked for. */
  testerSteps?: number;
  url: string;
  goal: string;
  icp: string;
  unit: "individual" | "business";
  units: number;
  employees: number;
  maxSteps: number;
  inclusion: boolean;
  languages: string[];
  concurrency: number;
  mailpit?: string;
  emailDomain: string;
  sandboxOutbox?: string;
  outDir: string;
}

const count = (v: unknown, name: string, min: number) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) throw new Error(`${name} should be a whole number, ${min} or more (got "${v}").`);
  return n;
};

/** debutly.json names the outbox and the environment holds its token, so it goes only to the app under test or this machine. */
function outboxAddress(address: string | undefined, appUrl: string): string | undefined {
  if (!address) return undefined;
  if (!URL.canParse(address)) throw new Error(`sandboxOutbox: "${address}" is not a web address.`);
  const { origin, hostname } = new URL(address);
  if (origin !== new URL(appUrl).origin && !LOCAL_HOST.test(hostname)) throw new Error(`sandboxOutbox is on ${origin}, which is not the app under test. Its token is only sent to the app itself.`);
  return address;
}

/** An earlier run's people.json, by the path the assistant gave: from the project's folder, unless it is absolute. */
export const peoplePath = (people: string, folder: string) => (isAbsolute(people) ? people : resolve(folder, people));

/** The run's settings, or an error in words that say what to give. */
export function hostSettings(asked: HostRequest, config: DebutlyConfig, folder: string, earlier?: EarlierRun, now = new Date()): HostSettings {
  configArgs(config); // refuses a setting it doesn't know, as `debutly run` does
  const url = text(asked.url) ?? text(config.url) ?? "";
  // People of an earlier run go after what they went after then, unless told otherwise.
  const goal = text(asked.goal) ?? earlier?.goal ?? text(config.goal) ?? "";
  const icp = text(asked.icp) ?? text(config.icp) ?? "";
  const file = besideAsked(config, asked);
  const crew = earlier
    ? crewOf(earlier.units)
    : crewFor({ as: asked.as ?? text(file.as), customers: asked.customers ?? file.customers, agents: file.agents, testers: asked.testers ?? file.testers, goal, icp, tier: text(file.tier), unit: asked.unit ?? file.unit });
  const { as, profiles } = crew;
  const missing = missingSettings(crew, { url, goal, icp });
  if (missing.length) throw new Error(`A run needs ${inWords(missing)}: pass it, or put it in debutly.json.`);
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) throw new Error(`"${url}" is not a web address. Give the test copy's address, for example http://localhost:3000.`);
  const unit = asked.unit ?? config.unit ?? "individual";
  if (unit !== "individual" && unit !== "business") throw new Error(`unit should be individual or business (got "${unit}").`);
  const staff = asked.employees ?? config.employees;
  const size = resolveRunSize({
    tier: text(config.tier),
    units: crew.customers,
    employees: staff === undefined ? undefined : count(staff, "employees", 0),
  });
  const employees = unit === "business" ? Math.min(size.employees, MAX_EMPLOYEES) : 0;
  const most = Math.floor(MAX_CUSTOMERS / (1 + employees));
  const again = peopleOf(earlier?.units ?? []).filter((p) => !p.tester).length;
  if (again > MAX_CUSTOMERS) throw new Error(`${asked.people} holds ${again} customers; a run played by you takes at most ${MAX_CUSTOMERS}. Use a smaller run's, or leave it out.`);
  // A number is brought down to what one assistant can play; a described customer isn't dropped unsaid.
  if (!earlier && profiles.length > most) throw new Error(`${profiles.length} customers are described; a run played by you takes at most ${most}${employees ? ` businesses of ${1 + employees} people` : ""}.`);
  const steps = asked.maxSteps ?? config.maxSteps;
  return {
    as,
    testers: crew.testers,
    profiles,
    testerSteps: steps === undefined ? undefined : count(steps, "maxSteps", 1),
    url,
    goal,
    icp,
    unit,
    units: Math.max(1, Math.min(size.units, most)),
    employees,
    maxSteps: count(steps ?? CUSTOMER_STEPS, "maxSteps", 1),
    inclusion: asked.inclusion ?? !(config.inclusion === "off" || config.inclusion === false),
    languages: parseLanguages(asked.languages ?? text(config.languages)),
    concurrency: count(config.concurrency ?? (as === "customer" ? 3 : 4), "concurrency", 1),
    mailpit: text(asked.mailpit) ?? text(config.mailpit),
    emailDomain: text(config.emailDomain) ?? "agents.test",
    sandboxOutbox: outboxAddress(text(config.sandboxOutbox), url),
    outDir: join(folder, ".debutly", "runs", now.toISOString().replace(/[:.]/g, "-")),
  };
}

export interface Customer {
  persona: Persona;
  /** The company, in a business crew. */
  company?: string;
  /** Its browser has been opened; its first page may still be on the way. */
  opened?: true;
  /** When someone was last given this customer's page to play. */
  playedAt?: number;
  /** Turns the assistant has answered. */
  turns: number;
  session?: Session;
}

export interface HostDeps {
  /** Makes sure the agents' browser is there, downloading it if not. */
  prepareBrowser: () => Promise<void>;
  sandboxToken?: string;
}

/** One run whose agents a coding assistant plays: the same run as `debutly run`, with a Desk for its model. */
export class HostRun {
  readonly desk: Desk;
  readonly customers = new Map<string, Customer>();
  state: "preparing" | "running" | "finished" | "stopped" | "failed" = "preparing";
  problem?: string;
  result?: SimulationResult;
  /** Settles when the run is over, whichever way; never rejects. */
  readonly over: Promise<void>;
  private stopping = false;
  private markStopped = () => {};
  private readonly stopped = new Promise<void>((resolve) => (this.markStopped = resolve));

  constructor(
    readonly settings: HostSettings,
    deps: HostDeps,
    /** An earlier run's people; without them the assistant is asked to think some up. */
    private readonly people?: CustomerUnit[],
    idleMs?: number,
  ) {
    this.desk = new Desk(idleMs);
    this.over = this.run(deps).then(
      (result) => {
        this.result = result;
        this.end(this.stopping ? "stopped" : "finished");
      },
      (err: unknown) => {
        this.problem = err instanceof Error ? err.message : String(err);
        this.end(this.stopping ? "stopped" : "failed");
      },
    );
  }

  get ended(): boolean {
    return this.state === "finished" || this.state === "stopped" || this.state === "failed";
  }

  /** Agents stop where they are; the report covers what they did until then. */
  async stop(): Promise<void> {
    this.stopping = true;
    this.markStopped();
    this.desk.close();
    await this.over;
  }

  /** Waits until `ready` holds, for at most `ms`. */
  async until(ready: () => boolean, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (!ready()) {
      const left = deadline - Date.now();
      if (left <= 0) return false;
      await this.desk.change(left);
    }
    return true;
  }

  private end(state: "finished" | "stopped" | "failed"): void {
    this.state = state;
    this.desk.notify();
  }

  private meet(units: CustomerUnit[]): void {
    for (const u of units) {
      const people = u.kind === "individual" ? [u.person] : [u.owner, ...u.employees];
      for (const persona of people) if (persona.tester !== "sweep") this.customers.set(persona.id, { persona, turns: 0, ...(u.kind === "business" ? { company: u.business.name } : {}) });
    }
  }

  private async cast(): Promise<CustomerUnit[]> {
    const s = this.settings;
    if (this.people) return this.people;
    const testers = s.testers.length ? testerUnits(s.testers) : [];
    return s.as === "tester" ? testers : [...(await this.customersFor(s)), ...testers];
  }

  private async customersFor(s: HostSettings): Promise<CustomerUnit[]> {
    const made = await generateUnits(this.desk.client(SETUP), s.icp, { kind: s.unit, count: s.units, employees: s.employees, languages: s.languages, profiles: s.profiles });
    const dayOfYear = Math.floor((Date.now() - Date.UTC(new Date().getUTCFullYear(), 0, 1)) / 86_400_000);
    return withLanguages(withDevices(s.inclusion ? withInclusion(made, dayOfYear) : made), s.languages);
  }

  private async run(deps: HostDeps): Promise<SimulationResult> {
    const s = this.settings;
    // The customers can be thought up while the browser downloads.
    const browser = deps.prepareBrowser();
    browser.catch(() => {}); // awaited below; until then a failure is not "unhandled"
    const units = await this.cast();
    await Promise.race([browser, this.stopped]);
    if (this.stopping) throw new RunCancelledError();
    // Reports hold everything typed and seen; keep them out of the project's git.
    const reports = dirname(dirname(s.outDir));
    await mkdir(reports, { recursive: true });
    await writeFile(join(reports, ".gitignore"), "*\n", { flag: "wx" }).catch(() => {}); // there already
    this.meet(units);
    this.state = "running";
    this.desk.notify();
    return runSimulation({
      url: s.url,
      goal: s.goal,
      units,
      llm: this.desk.client(SETUP),
      llmFor: (p) => {
        const customer = this.customers.get(p.id);
        if (customer) customer.opened = true;
        return this.desk.client(p.id);
      },
      judge: this.desk.client(SETUP),
      maxSteps: s.maxSteps,
      testerSteps: s.testerSteps,
      concurrency: s.concurrency,
      outDir: s.outDir,
      inbox: s.mailpit ? new MailpitInbox(s.mailpit) : undefined,
      emailDomain: s.emailDomain,
      sandboxOutbox: s.sandboxOutbox ? new HttpSandboxOutbox(s.sandboxOutbox, deps.sandboxToken ?? "") : undefined,
      shouldStop: () => this.stopping,
      onAgentDone: (session) => {
        const customer = this.customers.get(session.agentId);
        if (customer) customer.session = session;
        this.desk.notify();
      },
    });
  }
}

/** debutly.json from the project folder; none is fine when the run is told everything. */
export function projectConfig(folder: string): DebutlyConfig {
  if (!existsSync(folder)) throw new Error(`There is no folder ${folder}.`);
  return readConfig(folder) ?? {};
}
