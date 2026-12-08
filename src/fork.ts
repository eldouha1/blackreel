import { guardOverwrite } from "./safe.js";
import { appendFileSync, writeFileSync } from "node:fs";
import { buildMessages } from "./retest.js";
import { computeCost, DEFAULT_PRICES, PriceTable } from "./pricing.js";
import type { Ev } from "./diff.js";

export interface ForkOptions {
  /** Rewind to just before the event with this seq. */
  at: number;
  /** New user prompt to put at that point. If the event at `at` is a prompt it is replaced. */
  edit?: string;
  /** Write the fork here. */
  out: string;
  /** Overwrite `out` if it exists. */
  force?: boolean;
  /** Ask a model to continue from the fork point. */
  run?: { target: string; path?: string; model?: string; apiKey?: string; temperature?: number; prices?: PriceTable; fetchFn?: typeof fetch };
}

export interface ForkResult {
  kept: number;
  edited: boolean;
  reply?: string;
  model?: string;
}

/**
 * Copy a recording up to a point, optionally change what the user said there, and optionally
 * ask a model to continue from it. The result is a new valid .bbx file. The original is untouched.
 */
export async function forkSession(events: Ev[], opts: ForkOptions): Promise<ForkResult> {
  if (!Number.isInteger(opts.at) || opts.at < 1 || opts.at > events.length) {
    throw new Error(`--at must be a whole number from 1 to ${events.length}`);
  }
  const kept = events.slice(0, opts.at).map((e) => ({ ...e }));
  let edited = false;
  if (opts.edit !== undefined) {
    // Replace the user prompt at the fork point, or insert one before it.
    kept.push({ v: 1, seq: opts.at, t: new Date().toISOString(), type: "prompt", text: opts.edit } as Ev);
    edited = true;
  }
  const first = kept[0];
  if (first && first.type === "session_start") {
    first.meta = { ...(first.meta ?? {}), forkedFromSeq: opts.at, edited };
  }
  let seq = kept.length;
  const out: Ev[] = [...kept];
  const result: ForkResult = { kept: opts.at, edited };
  if (opts.run) {
    const run = opts.run;
    const doFetch = run.fetchFn ?? fetch;
    const lastModel = [...events].reverse().find((e) => e.type === "response" && e.model)?.model;
    const model = run.model ?? lastModel;
    const url = run.target.replace(/\/+$/, "") + (run.path ?? "/v1/chat/completions");
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (run.apiKey) headers.authorization = `Bearer ${run.apiKey}`;
    const r = await doFetch(url, { method: "POST", headers, body: JSON.stringify({ model, messages: buildMessages(out), temperature: run.temperature ?? 0, stream: false }) });
    const text = await r.text();
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0, 200)}`);
    const j = JSON.parse(text);
    const reply = typeof j?.choices?.[0]?.message?.content === "string" ? j.choices[0].message.content : "";
    const m = j?.model ?? model;
    const tin = j?.usage?.prompt_tokens;
    const tout = j?.usage?.completion_tokens;
    const cost = typeof j?.usage?.cost === "number" ? j.usage.cost : computeCost(m, tin, tout, run.prices ?? DEFAULT_PRICES);
    out.push({ v: 1, seq: seq++, t: new Date().toISOString(), type: "response", text: reply, model: m, tokensIn: tin, tokensOut: tout, ...(cost !== undefined ? { costUsd: cost } : {}) } as Ev);
    result.reply = reply;
    result.model = m;
  }
  out.push({ v: 1, seq: seq++, t: new Date().toISOString(), type: "session_end" } as Ev);
  guardOverwrite(opts.out, opts.force);
  writeFileSync(opts.out, "");
  for (const e of out) appendFileSync(opts.out, JSON.stringify(e) + "\n");
  return result;
}
