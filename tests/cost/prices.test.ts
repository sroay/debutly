import { expect, it, vi } from "vitest";
import { CAUTIOUS_PRICE, fetchModelPrice, priceOrCautious } from "../../src/cost/prices";

const catalogue = { data: [{ id: "google/gemini-3.8-flash", pricing: { prompt: "0.00000075", completion: "0.00000375" } }] };

it("reads USD-per-token prices from OpenRouter's model list as per-million", async () => {
  const fetchFn = vi.fn(async () => Response.json(catalogue));
  expect(await fetchModelPrice("google/gemini-3.8-flash", fetchFn as unknown as typeof fetch)).toEqual({ inputPerMTok: 0.75, outputPerMTok: 3.75 });
  expect(fetchFn).toHaveBeenCalledWith("https://openrouter.ai/api/v1/models");
});

it("falls back to the built-in table when the list is unreachable", async () => {
  const fetchFn = vi.fn(async () => {
    throw new Error("offline");
  });
  expect(await fetchModelPrice("deepseek/deepseek-v4-flash", fetchFn as unknown as typeof fetch)).toEqual({ inputPerMTok: 0.079, outputPerMTok: 0.159 });
});

it("treats a negative (variable) or missing price in the list as unknown", async () => {
  const fetchFn = vi.fn(async () => Response.json({ data: [{ id: "a/router", pricing: { prompt: "-1", completion: "-1" } }, { id: "a/new", pricing: {} }] }));
  expect(await fetchModelPrice("a/router", fetchFn as unknown as typeof fetch)).toBeNull();
  expect(await fetchModelPrice("a/new", fetchFn as unknown as typeof fetch)).toBeNull();
});

it("has a cautious stand-in price so --max-cost still guards a model without one", () => {
  expect(CAUTIOUS_PRICE.inputPerMTok).toBeGreaterThanOrEqual(5);
  expect(CAUTIOUS_PRICE.outputPerMTok).toBeGreaterThanOrEqual(25);
});

it("uses the cautious price and warns for a model with no price, and leaves a known price alone", () => {
  const warn = vi.fn();
  expect(priceOrCautious(null, "x/newer-model", warn)).toEqual({ price: CAUTIOUS_PRICE, assumed: true });
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("x/newer-model"));
  const known = { inputPerMTok: 1, outputPerMTok: 2 };
  expect(priceOrCautious(known, "m", warn)).toEqual({ price: known, assumed: false });
  expect(warn).toHaveBeenCalledTimes(1);
});

it("finds a model however the provider spells it", async () => {
  const list = {
    data: [
      { id: "anthropic/claude-haiku-5.5:batch", pricing: { prompt: "0.00000005", completion: "0.00000025" } },
      { id: "anthropic/claude-haiku-5.5", pricing: { prompt: "0.0000001", completion: "0.0000005" } },
      ...catalogue.data,
    ],
  };
  const fetchFn = vi.fn(async () => Response.json(list)) as unknown as typeof fetch;
  // Gemini's own endpoint drops the vendor prefix; Anthropic's API writes the version with a dash.
  expect(await fetchModelPrice("gemini-3.8-flash", fetchFn)).toEqual({ inputPerMTok: 0.75, outputPerMTok: 3.75 });
  expect(await fetchModelPrice("claude-haiku-5-5", fetchFn)).toEqual({ inputPerMTok: 0.1, outputPerMTok: 0.5 });
});

it("finds a short name in the built-in table when offline", async () => {
  const offline = vi.fn(async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;
  expect(await fetchModelPrice("claude-haiku-4-5", offline)).toEqual({ inputPerMTok: 1, outputPerMTok: 5 });
  expect(await fetchModelPrice("claude-opus-5", offline)).toEqual({ inputPerMTok: 5, outputPerMTok: 25 });
});

it("says the price is unknown rather than guessing", async () => {
  const fetchFn = vi.fn(async () => Response.json({ data: [] }));
  expect(await fetchModelPrice("someone/unknown-model", fetchFn as unknown as typeof fetch)).toBeNull();
});
