import { Recorder } from "./recorder.js";
import { computeCost, DEFAULT_PRICES, PriceTable } from "./pricing.js";
import type { Ev } from "./diff.js";

export interface TestOptions {
  /** Base URL of an OpenAI-compatible API, for example https://api.openai.com */
  target: string;
  /** Request path. Default /v1/chat/completions */
  path?: string;
  /** Use this model instead of the recorded one. */
  model?: string;
  apiKey?: string;
  temperature?: number;
  /** Replace text in system and user prompts before sending: [from, to] pairs. */
  replace?: [string, string][];
  /** Replace every system prompt with this text. */
  system?: string;
  /** 0 to 1. 1 means the new reply must match the recorded one exactly (after trimming spaces). */
  similar?: number;
  /** Write the new run to this .bbx file so you can `blackreel diff` it. */
  out?: string;
  prices?: PriceTable;
  /** For tests. */
  fetchFn?: typeof fetch;
}

export interface StepResult {
  /** seq of the recorded response event */
  seq: number;
  status: "same" | "changed" | "skipped" | "error";
  reason?: string;
  recorded?: string;
  actual?: string;
  similarity?: number;
}

export interface TestResult {
  steps: StepResult[];
  changed: number;
  same: number;
  skipped: number;
  errors: number;
}

const words = (s: string) => s.toLowerCase().split(/\s+/).filter(Boolean);

/** Word overlap, 0 to 1. Order is ignored. */
export function similarity(a: string, b: string): number {
  const x = new Set(words(a));
  const y = new Set(words(b));
  if (x.size === 0 && y.size === 0) return 1;
  let inter = 0;
  for (const w of x) if (y.has(w)) inter++;
  return inter / (x.size + y.size - inter);
}

function applyReplace(text: string, pairs: [string, string][] | undefined): string {
  let out = text;
  for (const [from, to] of pairs ?? []) out = out.split(from).join(to);
  return out;
}

/**
 * Re-run every plain model reply in a recording against a model and compare. Each step is sent
 * with the recorded history before it, so a change in step 3 does not hide or cause a change in
 * step 4. Steps where the model called a tool are skipped: the tool definitions are not stored in
 * the file, so the model could not be asked the same question.
 */
export async function runTest(events: Ev[], opts: TestOptions): Promise<TestResult> {
  const doFetch = opts.fetchFn ?? fetch;
  const url = opts.target.replace(/\/+$/, "") + (opts.path ?? "/v1/chat/completions");
  const prices = opts.prices ?? DEFAULT_PRICES;
  const similar = opts.similar ?? 1;
  const messages: any[] = [];
  const pendingCalls: { id: string; name: string; args: unknown }[] = [];
  const openCalls: { id: string; name: string }[] = [];
  const result: TestResult = { steps: [], changed: 0, same: 0, skipped: 0, errors: 0 };
  let n = 0;
  const rec = opts.out ? new Recorder(opts.out, { agent: "blackreel-test", meta: { source: "blackreel test", target: opts.target, model: opts.model } }) : undefined;
  let systemSet = false;

  for (const e of events) {
    if (e.type === "prompt") {
      if (e.role === "system") {
        if (opts.system !== undefined) {
          if (systemSet) continue;
          systemSet = true;
        }
        const text = opts.system ?? applyReplace(String(e.text), opts.replace);
        messages.push({ role: "system", content: text });
        rec?.prompt(text, "system");
      } else {
        const text = applyReplace(String(e.text), opts.replace);
        messages.push({ role: "user", content: text });
        rec?.prompt(text);
      }
    } else if (e.type === "tool_call") {
      const id = typeof e.id === "string" ? e.id : `call_${n++}`;
      pendingCalls.push({ id, name: String(e.name), args: e.args });
      openCalls.push({ id, name: String(e.name) });
    } else if (e.type === "tool_result") {
      const i = openCalls.findIndex((c) => c.name === e.name);
      const id = i >= 0 ? openCalls.splice(i, 1)[0].id : `call_${n++}`;
      messages.push({ role: "tool", tool_call_id: id, content: typeof e.result === "string" ? e.result : JSON.stringify(e.result) });
    } else if (e.type === "response") {
      const recorded = String(e.text ?? "");
      if (pendingCalls.length > 0) {
        messages.push({
          role: "assistant",
          content: recorded || null,
          tool_calls: pendingCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } })),
        });
        pendingCalls.length = 0;
        result.steps.push({ seq: e.seq, status: "skipped", reason: "step called a tool, and tool definitions are not in the file", recorded });
        result.skipped++;
        continue;
      }
      const body = { model: opts.model ?? e.model, messages: messages.map((m) => m), temperature: opts.temperature ?? 0, stream: false };
      try {
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
        const r = await doFetch(url, { method: "POST", headers, body: JSON.stringify(body) });
        const text = await r.text();
        if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0, 200)}`);
        const j = JSON.parse(text);
        const msg = j?.choices?.[0]?.message;
        const actual = typeof msg?.content === "string" ? msg.content : "";
        const calledTool = Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0;
        const sim = similarity(recorded, actual);
        const same = recorded.trim() === actual.trim() || (similar < 1 && sim >= similar);
        const model = j?.model ?? body.model;
        const tokensIn = j?.usage?.prompt_tokens;
        const tokensOut = j?.usage?.completion_tokens;
        rec?.response(actual, {
          model,
          tokensIn,
          tokensOut,
          costUsd: typeof j?.usage?.cost === "number" ? j.usage.cost : computeCost(model, tokensIn, tokensOut, prices),
        });
        if (calledTool) {
          result.steps.push({ seq: e.seq, status: "changed", reason: "new reply called a tool, the recording did not", recorded, actual, similarity: sim });
          result.changed++;
        } else if (same) {
          result.steps.push({ seq: e.seq, status: "same", recorded, actual, similarity: sim });
          result.same++;
        } else {
          result.steps.push({ seq: e.seq, status: "changed", recorded, actual, similarity: sim });
          result.changed++;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        rec?.error(err);
        result.steps.push({ seq: e.seq, status: "error", reason: message, recorded });
        result.errors++;
      }
      messages.push({ role: "assistant", content: recorded });
    }
  }
  rec?.close();
  return result;
}

/**
 * Chat messages for the history in a recording, in OpenAI format. A model reply that came with
 * tool calls becomes an assistant message with tool_calls, and tool results become tool messages.
 */
export function buildMessages(events: Ev[]): any[] {
  const messages: any[] = [];
  const pending: { id: string; name: string; args: unknown }[] = [];
  const open: { id: string; name: string }[] = [];
  let n = 0;
  for (const e of events) {
    if (e.type === "prompt") {
      messages.push({ role: e.role === "system" ? "system" : "user", content: String(e.text) });
    } else if (e.type === "tool_call") {
      const id = typeof e.id === "string" ? e.id : `call_${n++}`;
      pending.push({ id, name: String(e.name), args: e.args });
      open.push({ id, name: String(e.name) });
    } else if (e.type === "tool_result") {
      const i = open.findIndex((c) => c.name === e.name);
      const id = i >= 0 ? open.splice(i, 1)[0].id : `call_${n++}`;
      messages.push({ role: "tool", tool_call_id: id, content: typeof e.result === "string" ? e.result : JSON.stringify(e.result) });
    } else if (e.type === "response") {
      const text = String(e.text ?? "");
      if (pending.length > 0) {
        messages.push({ role: "assistant", content: text || null, tool_calls: pending.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } })) });
        pending.length = 0;
      } else {
        messages.push({ role: "assistant", content: text });
      }
    }
  }
  return messages;
}
