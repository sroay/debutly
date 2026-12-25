import { isOpenRouter } from "./openrouter";
import { OutOfCreditsError, type LlmClient, type LlmRequest } from "./types";

export interface OpenAiCompatibleOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** How hard the model thinks: sent in OpenRouter's or the OpenAI shape, by host. Clicking through pages rarely needs deep thinking. */
  reasoningEffort?: string;
  /**
   * OpenRouter provider routing, passed through: e.g. {"order":["google-ai-studio/flex"]} for
   * Gemini's half-price tier, or {"sort":"throughput"} for the fastest host of an open model.
   */
  provider?: Record<string, unknown>;
}

const MAX_ATTEMPTS = 4;
const MAX_WAIT_MS = 30_000;
const isRetryable = (status: number) => status === 429 || status >= 500;
// OpenRouter holds back credit for a reply of max_tokens. On a low balance it refuses with 402 and
// says what it can still cover ("You requested up to 16000 tokens, but can only afford 7001"); a
// reply that size is still plenty for most requests (an agent's is ~150 tokens), so ask again.
const AFFORDABLE = /can only afford (\d+)/;
const MIN_AFFORDABLE_TOKENS = 1024;
const NO_PICTURES = /image|vision|multi-?modal|content.{0,40}(string|text)/i;

export class OpenAiCompatibleLlm implements LlmClient {
  private outOfCredits?: OutOfCreditsError;
  /** The model turned a picture down: it gets the text alone from then on. */
  private blind = false;

  constructor(private readonly opts: OpenAiCompatibleOptions) {}

  get reasoningEffort(): string | undefined {
    return this.opts.reasoningEffort;
  }

  async complete(req: LlmRequest): Promise<string> {
    if (this.outOfCredits) throw this.outOfCredits;
    const fetchFn = this.opts.fetchFn ?? fetch;
    const openRouter = isOpenRouter(this.opts.baseUrl);
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let maxTokens = req.maxTokens ?? 4096;
    const body = () =>
      JSON.stringify({
        model: this.opts.model,
        max_tokens: maxTokens,
        messages: [{ role: "system", content: req.system }, ...req.messages.map((m, i) => (i === 0 && req.picture && !this.blind ? { role: m.role, content: [{ type: "image_url", image_url: { url: `data:image/jpeg;base64,${req.picture.toString("base64")}` } }, { type: "text", text: m.content }] } : m))],
        // OpenRouter's field is `reasoning: {effort}`; everyone else (OpenAI, Gemini's OpenAI
        // endpoint) takes `reasoning_effort` and refuses the whole request on an unknown field.
        ...(this.opts.reasoningEffort
          ? openRouter
            ? { reasoning: { effort: this.opts.reasoningEffort } }
            : { reasoning_effort: this.opts.reasoningEffort }
          : {}),
        // `provider` routing is OpenRouter's own too.
        ...(openRouter && this.opts.provider ? { provider: this.opts.provider } : {}),
        // OpenRouter then reports what each request actually cost.
        ...(openRouter ? { usage: { include: true } } : {}),
      });

    for (let attempt = 1; ; attempt++) {
      const res = await fetchFn(`${this.opts.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.opts.apiKey}` },
        body: body(),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          choices?: { message?: { content?: string | null } }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
        };
        if (data.usage) {
          const { prompt_tokens = 0, completion_tokens = 0, cost } = data.usage;
          req.onUsage?.({ inputTokens: prompt_tokens, outputTokens: completion_tokens, ...(typeof cost === "number" ? { costUsd: cost } : {}) });
        }
        return data.choices?.[0]?.message?.content ?? "";
      }
      const text = await res.text();
      // OpenRouter: the account (or the key's limit) can't cover this request.
      if (res.status === 402) {
        const affordable = Number(text.match(AFFORDABLE)?.[1]);
        if (affordable >= MIN_AFFORDABLE_TOKENS && affordable < maxTokens) {
          maxTokens = affordable;
          continue;
        }
        this.outOfCredits = new OutOfCreditsError(text);
        throw this.outOfCredits;
      }
      if (req.picture && !this.blind && !isRetryable(res.status) && NO_PICTURES.test(text)) {
        this.blind = true;
        console.warn(`${this.opts.model} can't look at pictures, so testers judge the design by the page's text alone.`);
        continue;
      }
      if (!isRetryable(res.status) || attempt >= MAX_ATTEMPTS) {
        throw new Error(`LLM HTTP ${res.status}: ${text}`);
      }
      const retryAfter = Number(res.headers.get("retry-after"));
      const waitMs = retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** attempt;
      await sleep(Math.min(waitMs, MAX_WAIT_MS));
    }
  }
}
