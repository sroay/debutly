import type { ModelPrice } from "../llm/meter";

// USD per million tokens, from OpenRouter's model list (2026-09-28; 5.5 models 2026-11-30). Used when it can't be reached.
const KNOWN: Record<string, ModelPrice> = {
  "google/gemini-3.8-flash": { inputPerMTok: 0.825, outputPerMTok: 4.125 },
  "z-ai/glm-5.3-flash": { inputPerMTok: 0.15, outputPerMTok: 0.5 },
  "deepseek/deepseek-v4-flash": { inputPerMTok: 0.079, outputPerMTok: 0.159 },
  "anthropic/claude-haiku-4.5": { inputPerMTok: 1, outputPerMTok: 5 },
  "anthropic/claude-haiku-5.5": { inputPerMTok: 0.1, outputPerMTok: 0.5 },
  "anthropic/claude-sonnet-5": { inputPerMTok: 2, outputPerMTok: 10 },
  "anthropic/claude-sonnet-5.5": { inputPerMTok: 2, outputPerMTok: 10 },
  "anthropic/claude-opus-5": { inputPerMTok: 5, outputPerMTok: 25 },
  "anthropic/claude-opus-5.5": { inputPerMTok: 4, outputPerMTok: 20 },
};

/**
 * What --max-cost assumes for a model whose price is unknown (a model newer than the list): the
 * top of the models above, so the limit still guards the run instead of refusing to start.
 */
export const CAUTIOUS_PRICE: ModelPrice = { inputPerMTok: 5, outputPerMTok: 25 };

/** The price to estimate with: the model's own, else the cautious stand-in (assumed: true) with a warning on stderr. */
export function priceOrCautious(price: ModelPrice | null, model: string, warn: (message: string) => void = console.warn): { price: ModelPrice; assumed: boolean } {
  if (price) return { price, assumed: false };
  warn(`No price found for ${model}; assuming $${CAUTIOUS_PRICE.inputPerMTok}/$${CAUTIOUS_PRICE.outputPerMTok} per million tokens so the cost limit still guards the run.`);
  return { price: CAUTIOUS_PRICE, assumed: true };
}

/**
 * One spelling for a model however a provider names it: no vendor prefix, lower case, and version
 * dots as dashes. So OpenRouter's "anthropic/claude-haiku-5.5", Anthropic's "claude-haiku-5-5" and
 * Gemini's own "gemini-3.8-flash" find the same price as their OpenRouter ids.
 */
export function modelKey(model: string): string {
  return model.toLowerCase().replace(/^.*\//, "").replace(/(\d)\.(\d)/g, "$1-$2");
}

/** The entry for `model` in a list of ids: the exact id first, else the same model under another spelling. */
function pick<T>(entries: [string, T][], model: string): T | undefined {
  const exact = entries.find(([id]) => id === model);
  if (exact) return exact[1];
  const key = modelKey(model);
  // Batch and other ":variant" prices are not what a live run pays.
  return entries.find(([id]) => !id.includes(":") && modelKey(id) === key)?.[1];
}

/** A model's price per million tokens: OpenRouter's live list, then the table above, else null (unknown). */
export async function fetchModelPrice(model: string, fetchFn: typeof fetch = fetch): Promise<ModelPrice | null> {
  try {
    const res = await fetchFn("https://openrouter.ai/api/v1/models");
    if (res.ok) {
      const { data = [] } = (await res.json()) as { data?: { id: string; pricing?: { prompt?: string; completion?: string } }[] };
      const pricing = pick(data.map((m) => [m.id, m.pricing] as [string, typeof m.pricing]), model);
      const input = Number(pricing?.prompt);
      const output = Number(pricing?.completion);
      // OpenRouter lists routers and some new models with no price or -1 (varies): unknown, not free.
      if (pricing?.prompt && pricing.completion && Number.isFinite(input) && Number.isFinite(output) && input >= 0 && output >= 0) {
        return { inputPerMTok: Math.round(input * 1e9) / 1e3, outputPerMTok: Math.round(output * 1e9) / 1e3 };
      }
    }
  } catch {
    // Offline or blocked: fall through to the table.
  }
  return pick(Object.entries(KNOWN), model) ?? null;
}
