import { createServer, Server } from "node:http";
import type { Ev } from "./diff.js";

export interface Step {
  text: string;
  model?: string;
  tokensIn?: number;
  tokensOut?: number;
  calls: { id: string; name: string; args: unknown }[];
}

export interface Plan {
  steps: Step[];
  /** Recorded tool results in order. */
  results: { name: string; args?: unknown; result: unknown }[];
}

function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)]));
  return v;
}
const same = (a: unknown, b: unknown) => JSON.stringify(canon(a ?? {})) === JSON.stringify(canon(b ?? {}));

/**
 * Turn a recording into the model replies and tool results to serve. A tool call belongs to the
 * next model reply (proxy recordings write the calls first, then the reply).
 */
export function buildPlan(events: Ev[]): Plan {
  const steps: Step[] = [];
  const results: Plan["results"] = [];
  let pending: Step["calls"] = [];
  const open: { id: string; name: string; args: unknown }[] = [];
  let n = 0;
  for (const e of events) {
    if (e.type === "tool_call") {
      const c = { id: typeof e.id === "string" ? e.id : `call_mock_${n++}`, name: String(e.name), args: e.args };
      pending.push(c);
      open.push(c);
    } else if (e.type === "response") {
      steps.push({ text: String(e.text ?? ""), model: e.model, tokensIn: e.tokensIn, tokensOut: e.tokensOut, calls: pending });
      pending = [];
    } else if (e.type === "tool_result") {
      const i = open.findIndex((c) => c.name === e.name);
      const call = i >= 0 ? open.splice(i, 1)[0] : undefined;
      results.push({ name: String(e.name), args: call?.args, result: e.result });
    }
  }
  return { steps, results };
}

function openAiBody(s: Step, model: string) {
  const msg: any = { role: "assistant", content: s.text || (s.calls.length ? null : "") };
  if (s.calls.length) msg.tool_calls = s.calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } }));
  return { id: "mock-1", object: "chat.completion", model, choices: [{ index: 0, message: msg, finish_reason: s.calls.length ? "tool_calls" : "stop" }], usage: { prompt_tokens: s.tokensIn ?? 0, completion_tokens: s.tokensOut ?? 0, total_tokens: (s.tokensIn ?? 0) + (s.tokensOut ?? 0) } };
}

function anthropicBody(s: Step, model: string) {
  const content: any[] = [];
  if (s.text) content.push({ type: "text", text: s.text });
  for (const c of s.calls) content.push({ type: "tool_use", id: c.id, name: c.name, input: c.args ?? {} });
  return { id: "mock-1", type: "message", role: "assistant", model, content, stop_reason: s.calls.length ? "tool_use" : "end_turn", usage: { input_tokens: s.tokensIn ?? 0, output_tokens: s.tokensOut ?? 0 } };
}

function sseOpenAi(s: Step, model: string): string {
  const ch = (delta: any, extra: any = {}) => `data: ${JSON.stringify({ model, choices: [{ index: 0, delta }], ...extra })}\n\n`;
  let out = ch({ role: "assistant" });
  if (s.text) out += ch({ content: s.text });
  s.calls.forEach((c, i) => { out += ch({ tool_calls: [{ index: i, id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } }] }); });
  out += `data: ${JSON.stringify({ model, choices: [{ index: 0, delta: {}, finish_reason: s.calls.length ? "tool_calls" : "stop" }], usage: { prompt_tokens: s.tokensIn ?? 0, completion_tokens: s.tokensOut ?? 0 } })}\n\ndata: [DONE]\n\n`;
  return out;
}

function sseAnthropic(s: Step, model: string): string {
  const ev = (name: string, d: any) => `event: ${name}\ndata: ${JSON.stringify({ type: name, ...d })}\n\n`;
  let out = ev("message_start", { message: { id: "mock-1", type: "message", role: "assistant", model, content: [], usage: { input_tokens: s.tokensIn ?? 0, output_tokens: 0 } } });
  let idx = 0;
  if (s.text) {
    out += ev("content_block_start", { index: idx, content_block: { type: "text", text: "" } });
    out += ev("content_block_delta", { index: idx, delta: { type: "text_delta", text: s.text } });
    out += ev("content_block_stop", { index: idx });
    idx++;
  }
  for (const c of s.calls) {
    out += ev("content_block_start", { index: idx, content_block: { type: "tool_use", id: c.id, name: c.name, input: {} } });
    out += ev("content_block_delta", { index: idx, delta: { type: "input_json_delta", partial_json: JSON.stringify(c.args ?? {}) } });
    out += ev("content_block_stop", { index: idx });
    idx++;
  }
  out += ev("message_delta", { delta: { stop_reason: s.calls.length ? "tool_use" : "end_turn" }, usage: { output_tokens: s.tokensOut ?? 0 } });
  out += ev("message_stop", {});
  return out;
}

export interface MockOptions {
  plan: Plan;
  /** When all replies are used: "error" answers 409, "loop" starts again from the first reply. */
  onExhausted?: "error" | "loop";
}

/**
 * An offline stand-in for the model API. It answers OpenAI chat completions and Anthropic
 * messages requests with the recorded replies in order, and serves recorded tool results at
 * POST /__blackreel/tool. It does not look at what the request asks, so it replays a run; it is
 * not a model.
 */
export function createMock(opts: MockOptions): Server {
  let next = 0;
  const used = new Map<number, number>();
  return createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body: any = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { /* ignore */ }
      const url = req.url ?? "";
      const send = (status: number, obj: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
      if (req.method === "POST" && url === "/__blackreel/tool") {
        const name = String(body?.name ?? "");
        const cands = opts.plan.results.map((r, i) => ({ r, i })).filter((x) => x.r.name === name);
        const exact = cands.find((x) => same(x.r.args, body?.args) && !used.has(x.i)) ?? cands.find((x) => same(x.r.args, body?.args));
        const pick = exact ?? cands.find((x) => !used.has(x.i));
        if (!pick) return send(404, { error: { message: `no recorded result for tool ${name}` } });
        used.set(pick.i, 1);
        return send(200, { result: pick.r.result, matchedArgs: !!exact });
      }
      const isOpenAi = req.method === "POST" && /\/chat\/completions$/.test(url);
      const isAnthropic = req.method === "POST" && /\/messages$/.test(url);
      if (!isOpenAi && !isAnthropic) return send(404, { error: { message: "blackreel mock serves chat completions, messages and /__blackreel/tool" } });
      if (next >= opts.plan.steps.length) {
        if (opts.onExhausted === "loop" && opts.plan.steps.length) next = 0;
        else return send(409, { error: { message: `blackreel mock: all ${opts.plan.steps.length} recorded replies were already used`, type: "mock_exhausted" } });
      }
      const step = opts.plan.steps[next++];
      const model = step.model ?? body?.model ?? "mock";
      if (body?.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(isOpenAi ? sseOpenAi(step, model) : sseAnthropic(step, model));
      } else {
        send(200, isOpenAi ? openAiBody(step, model) : anthropicBody(step, model));
      }
    });
  });
}
