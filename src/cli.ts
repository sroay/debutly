import "./util/legacy-env";
import "./util/key-defaults";
import { parseArgs } from "node:util";
import { Queue, QueueEvents } from "bullmq";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readConfig } from "./config";
import { agentsOf, customerAgent, estimateAgentsCost, estimatePerceptionCost } from "./cost/estimate";
import { CAUTIOUS_PRICE, fetchModelPrice, priceOrCautious } from "./cost/prices";
import { agentCount, resolveRunSize } from "./cost/tiers";
import { DbArtifactStore, TeeArtifactStore } from "./artifacts/db";
import { S3ArtifactStore } from "./artifacts/s3";
import { LocalArtifactStore, type ArtifactStore } from "./artifacts/store";
import { MailpitInbox } from "./inbox/mailpit";
import { creditCheck, keyCreditsLeft } from "./llm/credits";
import { createLlms } from "./llm/factory";
import { OUT_OF_CREDITS } from "./llm/types";
import { generateUnits } from "./persona/generate";
import { testerUnits } from "./agent/tester";
import { withDevices, withInclusion } from "./persona/inclusion";
import { languageName, parseLanguages, withLanguages } from "./persona/language";
import { readPeople, type EarlierRun } from "./persona/people";
import { exhibitsFromSessions } from "./perception/exhibits";
import { runPerception } from "./perception/run-perception";
import { renderLaunchReadiness } from "./report/launch-readiness";
import { queueDispatch } from "./queue/dispatch";
import { AGENT_QUEUE, redisClient } from "./queue/jobs";
import { HttpSandboxOutbox } from "./sandbox/outbox";
import { runSimulation } from "./run";
import { openDb } from "./store/db";
import { PgRunStore } from "./store/pg-run-store";
import { buyersOf, CUSTOMER_STEPS, crewFor, crewOf, inWords, missingSettings, type Crew } from "./crew/crew";
import type { CustomerUnit, Persona } from "./types";
import { runOrigin } from "./util/run-origin";

const MAX_EMPLOYEES = 4;

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    // customer: people who try to reach the goal. tester: software testers and the page check. both.
    as: { type: "string" },
    // A number, or the flag once for each one, saying who they are or what they look at.
    customers: { type: "string", multiple: true },
    testers: { type: "string", multiple: true },
    goal: { type: "string" },
    icp: { type: "string" },
    // Customer units: "individual" (B2C, one person each) or "business" (owner + employees).
    unit: { type: "string", default: "individual" },
    // Run size: quick (3 units, owners only), standard (10, 2 employees each) or deep (30, 3 each).
    tier: { type: "string" },
    // The older name for --customers, as a number.
    agents: { type: "string" },
    // Employees per business crew (0 = owner only); overrides the tier.
    employees: { type: "string" },
    // Refuse to start if the run could cost more than this many USD.
    "max-cost": { type: "string" },
    // Screen-reader, low-vision, slow-connection and non-native-English agents, rotating nightly.
    inclusion: { type: "string", default: "on" },
    // Customers take up to CUSTOMER_STEPS; GLM-5.3 Flash, the default agent model, needs about 40% more than Gemini.
    // Testers take 45 to 100, by the ground they cover, unless this is given.
    "max-steps": { type: "string" },
    concurrency: { type: "string", default: "3" },
    out: { type: "string" },
    // Local mail catcher (e.g. Mailpit from `supabase start`) that gives agents real inboxes.
    mailpit: { type: "string" },
    // Keeps each agent's signed-in browser for `debutly hear`; holds session cookies, so keep it out of the report.
    "browser-state": { type: "string" },
    "email-domain": { type: "string", default: "agents.test" },
    // The app's sandbox outbox (token in DEBUTLY_SANDBOX_TOKEN), to separate failures the test environment caused.
    "sandbox-outbox": { type: "string" },
    // Record the run as it happens: postgres://… (or memory: for a throwaway in-process database).
    store: { type: "string" },
    // For the dashboard: which app this is, what started the run, and its CI page. In GitHub
    // Actions all three default from the workflow (repository name, event, run URL).
    app: { type: "string" },
    trigger: { type: "string" },
    "ci-url": { type: "string" },
    // Days to keep screenshots stored in the database (with --store and no S3), default 7.
    "screenshot-days": { type: "string", default: "7" },
    // Run agents on queue workers (npm run debutly:worker) instead of here: redis://…; needs a postgres --store.
    queue: { type: "string" },
    // Per-agent caps on top of --max-steps.
    "agent-token-cap": { type: "string" },
    "agent-minutes": { type: "string" },
    // After the depth run, this many breadth evaluators judge the pages the agents saw (Launch Readiness report).
    evaluators: { type: "string" },
    // Customers' first languages, as lang codes (ar,en): agents take them in turn.
    languages: { type: "string" },
    // An earlier run's people.json: the same agents and goal again, e.g. to see whether a fix worked.
    people: { type: "string" },
  },
});

const unitKind = values.unit;
let crew: Crew;
let earlier: EarlierRun | undefined;
let goal: string;
try {
  earlier = values.people ? await readPeople(values.people) : undefined;
  crew = earlier ? crewOf(earlier.units) : crewFor(values);
  // Rerun people go after what they went after before, unless told otherwise. An older people.json
  // doesn't say what that was, so there the project's own goal has to do. May end up empty: testers
  // need none, and described customers each go after what they want.
  goal = values.goal ?? earlier?.goal ?? (earlier && readConfig()?.goal?.toString()) ?? "";
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
if (earlier && (values.as ?? values.customers ?? values.agents ?? values.testers) !== undefined) {
  console.warn("--people says who goes, so --as, --customers, --agents and --testers are not used.");
}
const wantCustomers = crew.as !== "tester";
const missing = missingSettings(crew, { ...values, goal });
if (!values.url || missing.length || (unitKind !== "individual" && unitKind !== "business")) {
  if (missing.length) console.error(`A run needs ${inWords(missing)}: pass it as a flag, or put it in debutly.json.\n`);
  console.error(
    'Usage: npx debutly (settings in debutly.json; npx debutly init writes one) or npx debutly --url <url> --goal "<goal>" --icp "<ideal customer profile>" [--as customer|tester|both] [--customers N | --customers "<who>" --customers "<who>"] [--testers N | --testers design --testers "<what to look at>"] [--unit individual|business] [--tier quick|standard|deep] [--employees N] [--max-cost USD] [--inclusion on|off] [--max-steps 40] [--concurrency 3] [--out runs/x] [--mailpit http://127.0.0.1:54324] [--email-domain agents.test] [--sandbox-outbox http://localhost:3000/api/sandbox/outbox] [--store postgres://…] [--app name] [--trigger nightly|pr|manual] [--ci-url url] [--screenshot-days 7] [--browser-state dir] [--queue redis://…] [--agent-token-cap N] [--agent-minutes N] [--evaluators N] [--people runs/x/people.json]',
  );
  process.exit(1);
}
// Checked before anything is spent: a wrong code stops the run here.
let languages: string[];
try {
  languages = parseLanguages(values.languages);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
const size = resolveRunSize({
  tier: values.tier,
  units: wantCustomers ? crew.customers : undefined,
  employees: values.employees !== undefined ? Number(values.employees) : undefined,
});
const employees = Math.min(Math.max(size.employees || 0, 0), MAX_EMPLOYEES);
const count = size.units;
const maxSteps = Number(values["max-steps"] ?? CUSTOMER_STEPS);
const testerSteps = values["max-steps"] !== undefined ? maxSteps : undefined;
const icp = values.icp ?? "";
if (unitKind === "business" && employees > 0 && !values.mailpit) {
  console.warn("Business crews need --mailpit for invites; employees will be recorded as not invited.");
}

// Before anything is spent: what could this run cost?
const navModel = process.env.DEBUTLY_NAV_MODEL ?? (process.env.DEBUTLY_PROVIDER === "openai-compatible" ? "" : "claude-haiku-4-5");
const testers = crew.testers.length ? testerUnits(crew.testers) : [];
// The customers of a new run are not made up yet, but how many there will be is known.
const newCustomers = !earlier && wantCustomers ? agentCount(unitKind, { ...size, employees }) : 0;
const agents = [...Array.from({ length: newCustomers }, () => customerAgent(maxSteps)), ...agentsOf(earlier?.units ?? testers, maxSteps, testerSteps)];
const price = await fetchModelPrice(navModel);
const evaluatorCount = values.evaluators !== undefined ? Number(values.evaluators) : 0;
// No price for this model (newer than the list): estimate with a cautious stand-in, never refuse to run.
const { price: estimatePrice, assumed: assumedPrice } = priceOrCautious(price, navModel);
const depthEstimate = estimateAgentsCost(agents, estimatePrice);
const breadthEstimate = evaluatorCount ? estimatePerceptionCost({ evaluators: evaluatorCount, experiment: false, price: estimatePrice }) : { low: 0, high: 0 };
const estimate = breadthEstimate ? { low: depthEstimate.low + breadthEstimate.low, high: depthEstimate.high + breadthEstimate.high } : null;
console.log(
  estimate
    ? `Estimated cost: $${estimate.low.toFixed(2)}–$${estimate.high.toFixed(2)} (${agents.length} agents × up to ${Math.max(...agents.map((a) => a.steps))} steps${evaluatorCount ? ` + ${evaluatorCount} evaluators` : ""} on ${navModel}${assumedPrice ? `; no price found, so assuming $${CAUTIOUS_PRICE.inputPerMTok}/$${CAUTIOUS_PRICE.outputPerMTok} per million tokens` : ""})`
    : `Estimated cost: unknown (no price found for ${navModel})`,
);
if (values["max-cost"] !== undefined) {
  const ceiling = Number(values["max-cost"]);
  if (!estimate) {
    console.error(`Refusing to start: --max-cost is set but the price of ${navModel} is unknown.`);
    process.exit(1);
  }
  if (estimate.high > ceiling) {
    console.error(`Refusing to start: this run could cost up to $${estimate.high.toFixed(2)}, above --max-cost $${ceiling.toFixed(2)}.`);
    process.exit(1);
  }
}

// A key with a spending limit says what it has left: don't start a run it can't finish.
const credits = creditCheck(await keyCreditsLeft(process.env.DEBUTLY_BASE_URL ?? "", process.env.DEBUTLY_API_KEY ?? ""), estimate);
if (credits.refuse) {
  console.error(`Refusing to start: ${credits.refuse}`);
  process.exit(1);
}
if (credits.warn) console.warn(`Warning: ${credits.warn}`);

const { nav, judge } = createLlms(process.env);
let units: CustomerUnit[];
if (earlier) {
  console.log(`The same ${agents.length} agents as before, from ${values.people}:`);
  units = earlier.units;
} else if (!wantCustomers) {
  units = testers;
} else {
  console.log(`Generating ${count} ${unitKind === "business" ? `business crew(s) with ${employees} employees each` : "individual(s)"}...`);
  units = await generateUnits(judge, icp, { kind: unitKind, count, employees, languages, profiles: crew.profiles });
  if (values.inclusion !== "off") {
    const dayOfYear = Math.floor((Date.now() - Date.UTC(new Date().getUTCFullYear(), 0, 1)) / 86_400_000);
    units = withInclusion(units, dayOfYear);
  }
  units = [...withLanguages(withDevices(units), languages), ...testers];
}

const describe = (p: Persona) =>
  `${p.id} ${p.name}${p.role ? ` (${p.role})` : ""}${p.inclusion ? ` [${p.inclusion.replace(/_/g, " ")}]` : ""}${p.language && p.language !== "en" ? ` [${languageName(p.language)}]` : ""}: ${p.background}`;
for (const u of units) {
  if (u.kind === "individual") console.log(`  ${describe(u.person)}`);
  else {
    console.log(`  ${u.id} ${u.business.name}, ${u.business.archetype} of ~${u.business.size}, $${u.business.monthlyBudget}/mo`);
    for (const p of [u.owner, ...u.employees]) console.log(`    ${describe(p)}`);
  }
}

if (values.queue && (!values.store || values.store === "memory:")) {
  console.error("--queue needs --store postgres://…: workers record the agents there.");
  process.exit(1);
}
const outDir = values.out ?? `runs/${new Date().toISOString().replace(/[:.]/g, "-")}`;
const opened = values.store ? await openDb(values.store) : undefined;
const store = opened ? new PgRunStore(opened.db) : undefined;
const origin = runOrigin({ app: values.app, trigger: values.trigger, ciUrl: values["ci-url"] }, process.env);
const runId = store
  ? await store.createRun({ ...origin, targetUrl: values.url, goal, icp, tier: size.tier, unitKind, model: navModel, estimate })
  : undefined;
// Screenshots: S3 when it is configured; otherwise, with a store, the database (compact JPEGs,
// old ones pruned) as well as the run folder, so the dashboard has them with nothing but Postgres.
const s3 = runId ? S3ArtifactStore.fromEnv(process.env, runId) : undefined;
let artifacts: ArtifactStore | undefined = s3;
if (!s3 && opened && runId && values.store !== "memory:") {
  const pruned = await DbArtifactStore.prune(opened.db, Number(values["screenshot-days"]));
  if (pruned) console.log(`Pruned ${pruned} screenshots older than ${values["screenshot-days"]} days from the store.`);
  artifacts = new TeeArtifactStore([new LocalArtifactStore(join(outDir, "screenshots")), new DbArtifactStore(opened.db, runId)]);
}
if (runId) console.log(`Run ${runId} (cancel from anywhere with: npm run debutly:cancel -- ${runId} --store <url>)`);

// Kill switch: the first Ctrl+C lets agents stop at their next step and still writes
// the report; a second one exits at once.
let cancelled = false;
process.on("SIGINT", () => {
  if (cancelled) process.exit(130);
  cancelled = true;
  console.warn("\nCancelling: agents stop at their next step (Ctrl+C again to quit now)...");
  if (store && runId) void store.requestCancel(runId);
});

const queue = values.queue ? new Queue(AGENT_QUEUE, { connection: redisClient(values.queue) }) : undefined;
const queueEvents = values.queue ? new QueueEvents(AGENT_QUEUE, { connection: redisClient(values.queue) }) : undefined;
const caps = {
  maxTokens: values["agent-token-cap"] !== undefined ? Number(values["agent-token-cap"]) : undefined,
  maxMs: values["agent-minutes"] !== undefined ? Number(values["agent-minutes"]) * 60_000 : undefined,
};

console.log(`Running against ${values.url}${values.mailpit ? " (with inboxes)" : ""}...`);
const result = await runSimulation({
  url: values.url,
  goal,
  units,
  llm: nav,
  judge,
  maxSteps,
  testerSteps,
  concurrency: Number(values.concurrency),
  outDir,
  inbox: values.mailpit ? new MailpitInbox(values.mailpit) : undefined,
  emailDomain: values["email-domain"],
  sandboxOutbox: values["sandbox-outbox"] ? new HttpSandboxOutbox(values["sandbox-outbox"], process.env.DEBUTLY_SANDBOX_TOKEN ?? "") : undefined,
  store,
  runId,
  price,
  caps,
  shouldStop: () => cancelled,
  artifacts,
  browserStateDir: values["browser-state"],
  dispatch:
    queue && queueEvents && runId
      ? ({ runTag, onState }) =>
          queueDispatch(queue, queueEvents, {
            runId,
            targetUrl: values.url!,
            maxSteps,
            caps,
            price,
            mailpitUrl: values.mailpit,
            emailDomain: values["email-domain"] ?? "agents.test",
            runTag,
          }, testerSteps, onState)
      : undefined,
});
await queueEvents?.close();
await queue?.close();
await opened?.close();

if (evaluatorCount > 0) {
  const buyers = buyersOf(crew, icp) ?? "";
  console.log(`${evaluatorCount} evaluators judging the pages the agents saw...`);
  const perception = await runPerception({
    llm: nav,
    judge,
    icp: buyers,
    product: values.url,
    exhibitsByVariant: { main: exhibitsFromSessions(result.sessions) },
    evaluators: evaluatorCount,
    concurrency: Math.max(Number(values.concurrency), 8),
    price,
    judgePrice: await fetchModelPrice(process.env.DEBUTLY_JUDGE_MODEL ?? ""),
    functional: result.findings,
  });
  const readiness = join(outDir, "launch-readiness.md");
  await writeFile(readiness, renderLaunchReadiness({ target: values.url, icp: buyers, result: perception, functional: result.findings }));
  console.log(`Launch Readiness: ${readiness}`);
}

const noCredit = result.sessions.filter((s) => s.outcome === "error" && s.outcomeNote.startsWith(OUT_OF_CREDITS)).length;
if (noCredit) {
  const message = `The AI provider account ran out of credits: ${noCredit} of ${result.sessions.length} agents stopped early. Top up and run again.`;
  // On GitHub Actions, an annotation puts it on the run's summary page.
  console.error(process.env.GITHUB_ACTIONS ? `::error title=Debutly run cut short::${message}` : message);
}
const cost = result.usage.costUsd !== undefined ? `, cost $${result.usage.costUsd.toFixed(4)}` : "";
console.log(`Done: ${result.findings.length} findings${cost}. Report: ${result.reportPath}${runId ? ` (run ${runId})` : ""}`);
