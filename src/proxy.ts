import { createServer, IncomingMessage, Server, ServerResponse } from "node:http";
import { Recorder } from "./recorder.js";
import { computeCost, DEFAULT_PRICES, PriceTable } from "./pricing.js";

export interface ProxyOptions {
  /** Upstream base URL, for example https://api.openai.com */
  target: string;
  /** Path of the .bbx file to write */
  out: string;
  agent?: string;
  /** USD per 1M tokens by model. Defaults to the built-in table. */
  prices?: PriceTable;
}

interface Parsed {
  model?: string;
  text: string;
  tokensIn?: number;
  tokensOut?: number;
  tools: { name: string; args: unknown }[];
}

function lastUserText(body: any): string | undefined {
  const msgs = body?.messages;
  if (!Array.isArray(msgs)) return typeof body?.prompt === "string" ? body.prompt : undefined;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m?.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) {
      return m.content.filter((p: any) => p?.type === "text").map((p: any) => p.text).join("\n");
    }
  }
  return undefined;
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
      out.tools.push({ name: tc?.function?.name ?? "unknown", args: safeJson(tc?.function?.arguments ?? "{}") });
    }
    out.tokensIn = j.usage?.prompt_tokens;
    out.tokensOut = j.usage?.completion_tokens;
  } else if (Array.isArray(j?.content)) {
    for (const b of j.content) {
      if (b?.type === "text") out.text += b.text;
      if (b?.type === "tool_use") out.tools.push({ name: b.name, args: b.input });
    }
    out.tokensIn = j.usage?.input_tokens;
    out.tokensOut = j.usage?.output_tokens;
  }
  return out;
}

/** Parse a full server-sent-events body from OpenAI or Anthropic streaming. */
export function parseSse(raw: string): Parsed {
  const out: Parsed = { text: "", tools: [] };
  const oaTools = new Map<number, { name: string; args: string }>();
  const anTools = new Map<number, { name: string; args: string }>();
  for (const line of raw.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    let j: any;
    try {
      j = JSON.parse(data);
    } catch {
      continue;
    }
    if (j.model) out.model = j.model;
    // OpenAI chunks
    if (Array.isArray(j.choices)) {
      const d = j.choices[0]?.delta;
      if (typeof d?.content === "string") out.text += d.content;
      for (const tc of d?.tool_calls ?? []) {
        const cur = oaTools.get(tc.index ?? 0) ?? { name: "", args: "" };
        if (tc.function?.name) cur.name = tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        oaTools.set(tc.index ?? 0, cur);
      }
      if (j.usage) {
        out.tokensIn = j.usage.prompt_tokens;
        out.tokensOut = j.usage.completion_tokens;
      }
    }
    // Anthropic events
    switch (j.type) {
      case "message_start":
        out.model = j.message?.model ?? out.model;
        out.tokensIn = j.message?.usage?.input_tokens;
        break;
      case "content_block_start":
        if (j.content_block?.type === "tool_use") anTools.set(j.index, { name: j.content_block.name, args: "" });
        break;
      case "content_block_delta":
        if (j.delta?.type === "text_delta") out.text += j.delta.text;
        if (j.delta?.type === "input_json_delta") {
          const cur = anTools.get(j.index);
          if (cur) cur.args += j.delta.partial_json;
        }
        break;
      case "message_delta":
        if (j.usage?.output_tokens !== undefined) out.tokensOut = j.usage.output_tokens;
        break;
    }
  }
  for (const t of [...oaTools.values(), ...anTools.values()]) {
    out.tools.push({ name: t.name || "unknown", args: t.args ? safeJson(t.args) : {} });
  }
  return out;
}

function record(rec: Recorder, reqBody: any, parsed: Parsed, prices: PriceTable) {
  for (const t of parsed.tools) rec.toolCall(t.name, t.args);
  const model = parsed.model ?? reqBody?.model;
  rec.response(parsed.text, {
    model,
    costUsd: computeCost(model, parsed.tokensIn, parsed.tokensOut, prices),
    tokensIn: parsed.tokensIn,
    tokensOut: parsed.tokensOut,
  });
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// Headers that must not be copied between hops.
const HOP = new Set(["host", "connection", "content-length", "transfer-encoding", "keep-alive", "upgrade", "accept-encoding"]);
const DROP_RESPONSE = new Set(["content-encoding", "content-length", "transfer-encoding", "connection"]);

/**
 * Local recording proxy. Forwards every request to `target` unchanged and writes the
 * prompt, tool calls and response to a .bbx file. Request headers (including API keys)
 * are forwarded but never recorded.
 */
export function createProxy(opts: ProxyOptions): Server {
  const prices = opts.prices ?? DEFAULT_PRICES;
  const target = opts.target.replace(/\/+$/, "");
  const rec = new Recorder(opts.out, { agent: opts.agent ?? "proxy", meta: { target } });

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
      const prompt = lastUserText(reqJson);
      if (prompt !== undefined) rec.prompt(prompt);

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
      const chunks: Buffer[] = [];
      if (upstream.body) {
        for await (const chunk of upstream.body as any) {
          const b = Buffer.from(chunk);
          chunks.push(b);
          res.write(b);
        }
      }
      res.end();

      const text = Buffer.concat(chunks).toString("utf8");
      if (upstream.status >= 400) {
        const j: any = safeJson(text);
        rec.error(new Error(`upstream ${upstream.status}: ${j?.error?.message ?? (typeof j === "string" ? j.slice(0, 300) : "error")}`));
      } else if (isSse) {
        record(rec, reqJson, parseSse(text), prices);
      } else if (prompt !== undefined) {
        const j = safeJson(text);
        if (typeof j === "object" && j) record(rec, reqJson, parseJsonResponse(j), prices);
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
