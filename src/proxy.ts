import { createServer, IncomingMessage, Server, ServerResponse } from "node:http";
import { Recorder } from "./recorder.js";
import { StringDecoder } from "node:string_decoder";
import { computeCost, DEFAULT_PRICES, PriceTable } from "./pricing.js";

export interface ProxyOptions {
  /** Redact secrets (and user folders in paths) in memory before each event is written. Pattern-based, can miss things. */
  redact?: import("./redact.js").Rule[];
  /** Upstream base URL, for example https://api.openai.com */
  target: string;
  /** Path of the .bbx file to write */
  out: string;
  agent?: string;
  /** USD per 1M tokens by model. Defaults to the built-in table. */
  prices?: PriceTable;
  /** Record cost as 0. Defaults to true when the target is on this machine (for example Ollama). */
  free?: boolean;
  /** Stop forwarding requests once this many USD have been spent in this session. */
  budgetUsd?: number;
  /** Overwrite the output file if it exists. */
  force?: boolean;
  /** Called with budget warnings. Defaults to printing on stderr. */
  onWarn?: (message: string) => void;
}

interface Parsed {
  model?: string;
  text: string;
  tokensIn?: number;
  tokensOut?: number;
  tools: { id?: string; name: string; args: unknown }[];
  /** Cost reported by the upstream itself (OpenRouter sends usage.cost). */
  cost?: number;
}

function textOf(content: any): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.filter((x: any) => typeof x?.text === "string").map((x: any) => x.text).join("\n");
  return "";
}

export type ReqItem =
  | { kind: "system"; text: string }
  | { kind: "tools"; defs: unknown[] }
  | { kind: "prompt"; text: string }
  | { kind: "tool_result"; id?: string; result: unknown };

/**
 * What the request tells us that is new since the last response: the system prompt,
 * the user messages and the tool results sent back to the model. Earlier turns are
 * skipped because they were already recorded by earlier requests.
 */
export function requestItems(body: any): ReqItem[] {
  const items: ReqItem[] = [];
  if (!body || typeof body !== "object") return items;
  if (Array.isArray(body.tools) && body.tools.length) items.push({ kind: "tools", defs: body.tools });
  if (typeof body.prompt === "string") items.push({ kind: "prompt", text: body.prompt });
  if (body.system !== undefined) {
    const t = textOf(body.system);
    if (t) items.push({ kind: "system", text: t });
  }
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  for (const m of msgs) {
    if ((m?.role === "system" || m?.role === "developer") && textOf(m.content)) items.push({ kind: "system", text: textOf(m.content) });
  }
  let start = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]?.role === "assistant") {
      start = i + 1;
      break;
    }
  }
  for (const m of msgs.slice(start)) {
    if (m?.role === "tool") {
      items.push({ kind: "tool_result", id: m.tool_call_id, result: typeof m.content === "string" ? safeJson(m.content) : m.content });
    } else if (m?.role === "user") {
      if (Array.isArray(m.content)) {
        for (const part of m.content) {
          if (part?.type === "tool_result") {
            items.push({ kind: "tool_result", id: part.tool_use_id, result: typeof part.content === "string" ? safeJson(part.content) : part.content });
          }
        }
      }
      const t = textOf(Array.isArray(m.content) ? m.content.filter((x: any) => x?.type === "text") : m.content);
      if (t) items.push({ kind: "prompt", text: t });
    }
  }
  return items;
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/** Parse a complete (non-streaming) OpenAI chat completion or Anthropic message. */
export function parseJsonResponse(j: any): Parsed {
  const out: Parsed = { text: "", tools: [] };
  out.model = j?.model;
  if (Array.isArray(j?.choices)) {
    const msg = j.choices[0]?.message;
    if (typeof msg?.content === "string") out.text = msg.content;
    for (const tc of msg?.tool_calls ?? []) {
      out.tools.push({ ...(tc?.id ? { id: tc.id } : {}), name: tc?.function?.name ?? "unknown", args: safeJson(tc?.function?.arguments ?? "{}") });
    }
    out.tokensIn = j.usage?.prompt_tokens;
    out.tokensOut = j.usage?.completion_tokens;
    if (typeof j.usage?.cost === "number") out.cost = j.usage.cost;
  } else if (Array.isArray(j?.content)) {
    for (const b of j.content) {
      if (b?.type === "text") out.text += b.text;
      if (b?.type === "tool_use") out.tools.push({ ...(b.id ? { id: b.id } : {}), name: b.name, args: b.input });
    }
    out.tokensIn = j.usage?.input_tokens;
    out.tokensOut = j.usage?.output_tokens;
  }
  return out;
}

/**
 * Incremental parser for OpenAI and Anthropic server-sent events. Feed it chunks as they
 * arrive. It keeps only the unfinished line and the text and tool arguments built so far,
 * not the raw stream.
 */
export class SseParser {
  private out: Parsed = { text: "", tools: [] };
  private buf = "";
  private oaTools = new Map<number, { id?: string; name: string; args: string }>();
  private anTools = new Map<number, { id?: string; name: string; args: string }>();

  feed(chunk: string) {
    this.buf += chunk;
    let nl: number;
    while ((nl = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 1);
      this.line(line);
    }
  }

  finish(): Parsed {
    if (this.buf) this.line(this.buf);
    this.buf = "";
    const out = this.out;
    for (const t of [...this.oaTools.values(), ...this.anTools.values()]) {
      out.tools.push({ ...(t.id ? { id: t.id } : {}), name: t.name || "unknown", args: t.args ? safeJson(t.args) : {} });
    }
    return out;
  }

  private line(raw: string) {
    const line = raw.replace(/\r$/, "");
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let j: any;
    try {
      j = JSON.parse(data);
    } catch {
      return;
    }
    const out = this.out;
    if (j.model) out.model = j.model;
    // OpenAI chunks
    if (Array.isArray(j.choices)) {
      const d = j.choices[0]?.delta;
      if (typeof d?.content === "string") out.text += d.content;
      for (const tc of d?.tool_calls ?? []) {
        const cur = this.oaTools.get(tc.index ?? 0) ?? { name: "", args: "" };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name = tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        this.oaTools.set(tc.index ?? 0, cur);
      }
      if (j.usage) {
        out.tokensIn = j.usage.prompt_tokens;
        out.tokensOut = j.usage.completion_tokens;
        if (typeof j.usage.cost === "number") out.cost = j.usage.cost;
      }
    }
    // Anthropic events
    switch (j.type) {
      case "message_start":
        out.model = j.message?.model ?? out.model;
        out.tokensIn = j.message?.usage?.input_tokens;
        break;
      case "content_block_start":
        if (j.content_block?.type === "tool_use") this.anTools.set(j.index, { id: j.content_block.id, name: j.content_block.name, args: "" });
        break;
      case "content_block_delta":
        if (j.delta?.type === "text_delta") out.text += j.delta.text;
        if (j.delta?.type === "input_json_delta") {
          const cur = this.anTools.get(j.index);
          if (cur) cur.args += j.delta.partial_json;
        }
        break;
      case "message_delta":
        if (j.usage?.output_tokens !== undefined) out.tokensOut = j.usage.output_tokens;
        break;
    }
  }
}

/** Parse a full server-sent-events body from OpenAI or Anthropic streaming. */
export function parseSse(raw: string): Parsed {
  const p = new SseParser();
  p.feed(raw);
  return p.finish();
}

interface Ctx {
  rec: Recorder;
  prices: PriceTable;
  free: boolean;
  toolNames: Map<string, string>;
  lastSystem?: string;
  lastTools?: string;
  spent: number;
  budget?: number;
  warned80: boolean;
  warnedUnknown: boolean;
  warn: (m: string) => void;
}

function recordRequest(ctx: Ctx, body: any) {
  for (const it of requestItems(body)) {
    if (it.kind === "tools") {
      const key = JSON.stringify(it.defs);
      if (key === ctx.lastTools) continue;
      ctx.lastTools = key;
      ctx.rec.tools(it.defs);
    } else if (it.kind === "system") {
      if (it.text === ctx.lastSystem) continue;
      ctx.lastSystem = it.text;
      ctx.rec.prompt(it.text, "system");
    } else if (it.kind === "prompt") {
      ctx.rec.prompt(it.text);
    } else {
      const name = (it.id && ctx.toolNames.get(it.id)) || "unknown";
      ctx.rec.toolResult(name, it.result);
    }
  }
}

function record(ctx: Ctx, reqBody: any, parsed: Parsed) {
  for (const t of parsed.tools) {
    if (t.id) ctx.toolNames.set(t.id, t.name);
    ctx.rec.toolCall(t.name, t.args, t.id);
  }
  const model = parsed.model ?? reqBody?.model;
  const costUsd = parsed.cost ?? (ctx.free ? 0 : computeCost(model, parsed.tokensIn, parsed.tokensOut, ctx.prices));
  if (costUsd !== undefined) {
    ctx.spent += costUsd;
    if (ctx.budget !== undefined && !ctx.warned80 && ctx.spent >= ctx.budget * 0.8 && ctx.spent < ctx.budget) {
      ctx.warned80 = true;
      ctx.warn(`blackreel: $${ctx.spent.toFixed(4)} of the $${ctx.budget} budget used (80%).`);
    }
    if (ctx.budget !== undefined && ctx.spent >= ctx.budget) {
      ctx.warn(`blackreel: budget of $${ctx.budget} reached ($${ctx.spent.toFixed(4)} spent). Further requests will be refused.`);
    }
  } else if (ctx.budget !== undefined && !ctx.warnedUnknown) {
    ctx.warnedUnknown = true;
    ctx.warn(`blackreel: no price known for model "${model ?? "unknown"}", so its cost is not counted against the budget. Add it with --prices.`);
  }
  ctx.rec.response(parsed.text, { model, costUsd, tokensIn: parsed.tokensIn, tokensOut: parsed.tokensOut });
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const MAX_JSON = 20 * 1024 * 1024;

// Headers that must not be copied between hops.
const HOP = new Set(["host", "connection", "content-length", "transfer-encoding", "keep-alive", "upgrade", "accept-encoding"]);
const DROP_RESPONSE = new Set(["content-encoding", "content-length", "transfer-encoding", "connection"]);

/**
 * Local recording proxy. Forwards every request to `target` unchanged and writes the
 * prompt, tool calls and response to a .bbx file. Request headers (including API keys)
 * are forwarded but never recorded.
 */
export function createProxy(opts: ProxyOptions): Server {
  const target = opts.target.replace(/\/+$/, "");
  const rec = new Recorder(opts.out, { agent: opts.agent ?? "proxy", meta: { target }, overwrite: opts.force, redact: opts.redact });
  const host = (() => { try { return new URL(target).hostname; } catch { return ""; } })();
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  const ctx: Ctx = { rec, prices: opts.prices ?? DEFAULT_PRICES, free: opts.free ?? local, toolNames: new Map(), spent: 0, budget: opts.budgetUsd, warned80: false, warnedUnknown: false, warn: opts.onWarn ?? ((m) => console.error(m)) };

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let body: Buffer = Buffer.alloc(0);
    try {
      body = await readBody(req);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (!HOP.has(k) && typeof v === "string") headers[k] = v;
      }
      let reqJson: any;
      if (body.length) {
        try {
          reqJson = JSON.parse(body.toString("utf8"));
        } catch {
          /* not JSON, just forward it */
        }
      }
      if (ctx.budget !== undefined && ctx.spent >= ctx.budget) {
        const msg = `blackreel budget of $${ctx.budget} reached ($${ctx.spent.toFixed(4)} spent). Request not sent.`;
        rec.error(new Error(msg));
        res.writeHead(429, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: msg, type: "budget_exceeded", code: "blackreel_budget" } }));
        return;
      }
      recordRequest(ctx, reqJson);

      const upstream = await fetch(target + (req.url ?? "/"), {
        method: req.method,
        headers,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : new Uint8Array(body),
      });

      const outHeaders: Record<string, string> = {};
      upstream.headers.forEach((v, k) => {
        if (!DROP_RESPONSE.has(k)) outHeaders[k] = v;
      });
      res.writeHead(upstream.status, outHeaders);

      const isSse = (upstream.headers.get("content-type") ?? "").includes("text/event-stream");
      // Streams are parsed as they pass through, so memory stays flat. Plain JSON bodies
      // are kept (up to MAX_JSON bytes) because they have to be parsed whole.
      const sse = new SseParser();
      const decoder = new StringDecoder("utf8");
      const chunks: Buffer[] = [];
      let kept = 0;
      let errText = "";
      if (upstream.body) {
        for await (const chunk of upstream.body as any) {
          const b = Buffer.from(chunk);
          res.write(b);
          if (upstream.status >= 400 || !isSse) {
            if (kept + b.length <= MAX_JSON) {
              chunks.push(b);
              kept += b.length;
            }
          } else {
            sse.feed(decoder.write(b));
          }
        }
      }
      res.end();

      if (upstream.status >= 400) {
        errText = Buffer.concat(chunks).toString("utf8");
        const j: any = safeJson(errText);
        rec.error(new Error(`upstream ${upstream.status}: ${j?.error?.message ?? (typeof j === "string" ? j.slice(0, 300) : "error")}`));
      } else if (isSse) {
        sse.feed(decoder.end());
        record(ctx, reqJson, sse.finish());
      } else {
        const j = safeJson(Buffer.concat(chunks).toString("utf8"));
        if (typeof j === "object" && j && (Array.isArray((j as any).choices) || Array.isArray((j as any).content))) record(ctx, reqJson, parseJsonResponse(j));
      }
    } catch (err) {
      rec.error(err);
      if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "blackreel proxy: upstream request failed" } }));
    }
  });
  server.on("close", () => rec.close());
  return server;
}
