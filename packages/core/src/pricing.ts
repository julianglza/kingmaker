/**
 * X API pay-per-use prices in USD per resource returned, from
 * https://docs.x.com/x-api/getting-started/pricing (read 2026-12-02). X says prices can change;
 * override any of them with the X_PRICE_* environment variables.
 */
export interface XPrices {
  postRead: number;
  userRead: number;
  listRead: number;
}

export function xPrices(env: Record<string, string | undefined> = process.env): XPrices {
  const num = (key: string, fallback: number) => {
    const raw = env[key];
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) throw new Error(`${key} must be a non-negative number`);
    return value;
  };
  return {
    postRead: num('X_PRICE_POST_READ', 0.005),
    userRead: num('X_PRICE_USER_READ', 0.01),
    listRead: num('X_PRICE_LIST_READ', 0.005),
  };
}

/**
 * Claude API prices in USD per million tokens (Anthropic first-party rates, read 2026-12-02).
 * `long` applies to the whole request when the prompt exceeds `longPromptTokens`.
 */
interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  longPromptTokens?: number;
  long?: { input: number; output: number };
}

const MODEL_PRICES: Record<string, ModelPrice> = {
  'claude-haiku-5-5': {
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01,
    longPromptTokens: 100_000,
    long: { input: 0.5, output: 2.5 },
  },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  // Models a refused request can be re-run on by the server-side fallback.
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2 },
};

/** Anthropic's web search tool: USD per search, on top of tokens. */
export const WEB_SEARCH_USD = 0.01;

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
}

/** Cost of one Claude call in USD. Throws for a model with no known price, so spend is never guessed. */
export function llmCost(model: string, usage: LlmUsage): number {
  const price = MODEL_PRICES[model];
  if (!price) throw new Error(`No price configured for model "${model}"`);
  const cacheWrite = usage.cacheWriteTokens ?? 0;
  const cacheRead = usage.cacheReadTokens ?? 0;
  const promptTokens = usage.inputTokens + cacheWrite + cacheRead;
  const isLong = price.long && price.longPromptTokens && promptTokens > price.longPromptTokens;
  const input = isLong ? price.long!.input : price.input;
  const output = isLong ? price.long!.output : price.output;
  return (
    (usage.inputTokens * input +
      cacheWrite * input * 1.25 +
      cacheRead * price.cacheRead +
      usage.outputTokens * output) /
    1_000_000
  );
}
