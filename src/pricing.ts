import { readFileSync } from "node:fs";

/** USD per 1 million tokens. */
export interface Price {
  input: number;
  output: number;
}
export type PriceTable = Record<string, Price>;

/**
 * Built-in list prices, USD per 1M tokens, copied from the vendors' pricing pages
 * (developers.openai.com/api/docs/pricing and platform.claude.com/docs/en/about-claude/pricing)
 * in December 2026. Prices change. Check them, and override with `--prices prices.json`.
 */
export const DEFAULT_PRICES: PriceTable = {
  "gpt-4o": { input: 2.5, output: 10 },
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  "gpt-4.1": { input: 2, output: 8 },
  "gpt-4.1-mini": { input: 0.4, output: 1.6 },
  "gpt-5.4-mini": { input: 0.75, output: 4.5 },
  "gemini-2.5-pro": { input: 1.25, output: 10 },
  "gemini-2.5-flash": { input: 0.3, output: 2.5 },
  "gemini-2.5-flash-lite": { input: 0.1, output: 0.4 },
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
};

export function loadPrices(path: string): PriceTable {
  const j = JSON.parse(readFileSync(path, "utf8"));
  const out: PriceTable = {};
  for (const [k, v] of Object.entries<any>(j)) {
    if (typeof v?.input !== "number" || typeof v?.output !== "number") {
      throw new Error(`price for "${k}" needs numeric input and output (USD per 1M tokens)`);
    }
    out[k] = { input: v.input, output: v.output };
  }
  return out;
}

/** Find the price for a model. Exact match first, then the longest key that is a prefix (dated snapshots). */
export function findPrice(model: string | undefined, table: PriceTable): Price | undefined {
  if (!model) return undefined;
  // OpenRouter ids look like "openai/gpt-4o" or "google/gemini-2.5-pro:free". Try the full id first, then the part after the last "/" without a ":tag".
  const candidates = [model, model.split("/").pop()!, model.split("/").pop()!.split(":")[0]];
  for (const m of candidates) {
    if (table[m]) return table[m];
    let best: string | undefined;
    for (const k of Object.keys(table)) {
      if (m.startsWith(k) && (!best || k.length > best.length)) best = k;
    }
    if (best) return table[best];
  }
  return undefined;
}

/** Cost in USD, or undefined when the model or token counts are unknown. */
export function computeCost(model: string | undefined, tokensIn: number | undefined, tokensOut: number | undefined, table: PriceTable): number | undefined {
  const p = findPrice(model, table);
  if (!p || tokensIn === undefined || tokensOut === undefined) return undefined;
  const usd = (tokensIn * p.input + tokensOut * p.output) / 1_000_000;
  return Math.round(usd * 1e8) / 1e8;
}
