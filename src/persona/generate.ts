import { z } from "zod";
import type { LlmClient, LlmMessage } from "../llm/types";
import { languageRequest } from "./language";
import type { CustomerUnit, Persona } from "../types";

const PersonaSchema = z.object({
  // A period would break "You are <name>." in the agent prompt.
  name: z
    .string()
    .min(1)
    .refine((n) => !n.includes("."), "name must not contain a period"),
  background: z.string(),
  goal: z.string(),
  patience: z.enum(["low", "medium", "high"]),
  techSavvy: z.enum(["low", "medium", "high"]),
  // Asked for only with --languages; withLanguages() keeps it only if it's on the list.
  language: z
    .string()
    .transform((l) => l.trim().toLowerCase())
    .optional(),
});

const BusinessUnitSchema = z.object({
  business: z.object({
    name: z.string().min(1),
    archetype: z.string().min(1),
    size: z.number().int().positive(),
    monthlyBudget: z.number().nonnegative(),
    goal: z.string(),
  }),
  owner: PersonaSchema,
  employees: z.array(PersonaSchema.extend({ role: z.string().min(1) })),
});

// Personas describe customers, not their beliefs: no politics or religion.
const NEUTRAL = "Leave out politics and religion.";
const SYSTEM = `You design realistic, diverse customer personas for product simulation. Vary role, company size, budget, urgency, patience and technical skill. Include skeptical and hard-to-please people, not just enthusiasts. ${NEUTRAL} Output only a JSON array.`;
const INDIVIDUAL_SYSTEM = `You design realistic, diverse individual consumers for product simulation. Vary life and career stage, urgency, price sensitivity, region and technical skill. Include skeptical and hard-to-please people, not just enthusiasts. ${NEUTRAL} Output only a JSON array.`;
const BUSINESS_SYSTEM = `You design realistic, diverse businesses for product simulation. Vary archetype (agency, SME, small business, freelancer, startup, enterprise team), industry, size, budget and urgency. Give employees distinct everyday roles. Include skeptical and hard-to-please people, not just enthusiasts. ${NEUTRAL} Output only a JSON array.`;
const PERSONA_SHAPE = `{"name": first name only, "background": 1-2 sentences, "goal": what they want from this product, "patience": "low"|"medium"|"high", "techSavvy": "low"|"medium"|"high"}`;

function extractJsonArray(raw: string): unknown {
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start === -1 || end <= start) throw new Error("no JSON array in persona reply");
  return JSON.parse(raw.slice(start, end + 1));
}

const MAX_ATTEMPTS = 3;

/**
 * The people a reply describes, checked. One incomplete reply (two businesses of three without an
 * owner) ended a whole weekly run before it began (2026-12-13), so it says what was wrong and asks
 * again, as agents are asked.
 */
async function ask<T>(llm: LlmClient, system: string, content: string, schema: z.ZodType<T>): Promise<T> {
  const messages: LlmMessage[] = [{ role: "user", content }];
  for (let attempt = 1; ; attempt++) {
    const raw = await llm.complete({ system, messages: [...messages], maxTokens: 16000 });
    let problem: string;
    try {
      const parsed = schema.safeParse(extractJsonArray(raw));
      if (parsed.success) return parsed.data;
      problem = parsed.error.issues.map((i) => `${i.path.join(".") || "reply"}: ${i.message}`).join("; ");
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
    if (attempt >= MAX_ATTEMPTS) throw new Error(`the customers' descriptions were not usable after ${MAX_ATTEMPTS} tries: ${problem.slice(0, 500)}`);
    messages.push(
      { role: "assistant", content: raw || "(empty reply)" },
      { role: "user", content: `Your last reply was not valid: ${problem.slice(0, 500)}\nReply again with the whole JSON array, complete and nothing else.` },
    );
  }
}

export async function generatePersonas(llm: LlmClient, icp: string, count: number, system = SYSTEM, languages: string[] = [], profiles: string[] = []): Promise<Persona[]> {
  const parsed = await ask(
    llm,
    system,
    `${customersAre(icp)}Return a JSON array of ${count} distinct personas${oneEach(profiles)} Each item: ${PERSONA_SHAPE}.${withRequest(languages)}`,
    z.array(PersonaSchema).min(profiles.length, `there should be ${profiles.length}, one for each description`),
  );
  return parsed.slice(0, count).map((persona, i) => ({ id: `p${i + 1}`, ...persona, ...(profiles[i] ? { profile: profiles[i] } : {}) }));
}

export interface UnitOptions {
  kind: CustomerUnit["kind"];
  count: number;
  /** Employees per business crew (0 = owner only). */
  employees: number;
  /** First languages to give the people (lang codes); none means English. */
  languages?: string[];
  /** Who each one is, in the team's words; as many as `count`. */
  profiles?: string[];
}

const customersAre = (icp: string) => (icp ? `Ideal customer profile:\n${icp}\n\n` : "");
/** Asked for by description, a customer has to be that one: a run compares them by it. */
const oneEach = (profiles: string[]) =>
  profiles.length ? `, one for each of these descriptions, in this order (keep to all that a description says, make up the rest, and give each a goal that fits it):\n${profiles.map((p, i) => `${i + 1}. ${p}`).join("\n")}\n\n` : ".";

const withRequest = (languages: string[]) => (languages.length ? ` ${languageRequest(languages)}` : "");

/** Customer units from an ICP: individuals (B2C) or business crews of owner + employees (B2B). */
export async function generateUnits(llm: LlmClient, icp: string, o: UnitOptions): Promise<CustomerUnit[]> {
  if (o.kind === "individual") {
    const people = await generatePersonas(llm, icp, o.count, INDIVIDUAL_SYSTEM, o.languages, o.profiles);
    return people.map((person) => ({ kind: "individual", id: person.id, person }));
  }
  const parsed = await ask(
    llm,
    BUSINESS_SYSTEM,
    `${customersAre(icp)}Return a JSON array of ${o.count} distinct businesses${oneEach(o.profiles ?? [])} Each item: {"business": {"name": string, "archetype": string, "size": number of people, "monthlyBudget": number in USD they would spend on a tool like this, "goal": string}, "owner": the decision-maker, ${PERSONA_SHAPE}, "employees": ${o.employees} employees, each ${PERSONA_SHAPE.slice(0, -1)}, "role": their job title}}.${withRequest(o.languages ?? [])}`,
    z.array(BusinessUnitSchema).min(o.profiles?.length ?? 0, `there should be ${o.profiles?.length ?? 0}, one for each description`),
  );
  return parsed.slice(0, o.count).map((u, i) => {
    const id = `u${i + 1}`;
    return {
      kind: "business",
      id,
      business: u.business,
      owner: { id: `${id}-o`, ...u.owner, role: "Owner", ...(o.profiles?.[i] ? { profile: o.profiles[i] } : {}) },
      employees: u.employees.slice(0, o.employees).map((e, j) => ({ id: `${id}-e${j + 1}`, ...e })),
    };
  });
}
