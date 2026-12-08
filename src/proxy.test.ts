import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, Server } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createProxy, parseSse, SseParser, requestItems } from "./proxy.js";
import { validateFile } from "./validate.js";

const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));
const close = (s: Server) => new Promise<void>((r) => { s.close(() => r()); (s as any).closeAllConnections?.(); });
const read = (p: string) => readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

function fakeUpstream() {
  const seen: { auth?: string }[] = [];
  const server = createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      seen.push({ auth: req.headers.authorization as string | undefined });
      const body = JSON.parse(b || "{}");
      if (req.url === "/v1/chat/completions" && body.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write('data: {"model":"gpt-x","choices":[{"delta":{"content":"Hel"}}]}\n\n');
        res.write('data: {"choices":[{"delta":{"content":"lo"}}]}\n\n');
        res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"get_time","arguments":"{\\"tz\\":"}}]}}]}\n\n');
        res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"UTC\\"}"}}]}}],"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n');
        res.end("data: [DONE]\n\n");
      } else if (req.url === "/v1/chat/completions") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ model: "gpt-x", choices: [{ message: { content: "Hi there" } }], usage: { prompt_tokens: 5, completion_tokens: 2 } }));
      } else if (req.url === "/v1/messages") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ model: "claude-x", content: [{ type: "text", text: "Bonjour" }, { type: "tool_use", name: "search", input: { q: "x" } }], usage: { input_tokens: 9, output_tokens: 4 } }));
      } else {
        res.writeHead(429, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "rate limited" } }));
      }
    });
  });
  return { server, seen };
}

async function setup() {
  const up = fakeUpstream();
  const upPort = await listen(up.server);
  const out = join(mkdtempSync(join(tmpdir(), "bbx-")), "p.bbx");
  const proxy = createProxy({ target: `http://127.0.0.1:${upPort}`, out });
  const port = await listen(proxy);
  return { up, proxy, port, out, done: async () => { await close(proxy); await close(up.server); } };
}

const post = (port: number, path: string, body: unknown) =>
  fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer sk-secret-123" }, body: JSON.stringify(body) });

test("records an OpenAI chat completion and forwards the key without storing it", async () => {
  const s = await setup();
  const r = await post(s.port, "/v1/chat/completions", { model: "gpt-x", messages: [{ role: "user", content: "hello" }] });
  assert.equal((await r.json() as any).choices[0].message.content, "Hi there");
  await s.done();
  const ev = read(s.out);
  assert.equal(s.up.seen[0].auth, "Bearer sk-secret-123");
  assert.ok(!readFileSync(s.out, "utf8").includes("sk-secret"));
  assert.equal(ev.find((e) => e.type === "prompt").text, "hello");
  const resp = ev.find((e) => e.type === "response");
  assert.equal(resp.text, "Hi there");
  assert.equal(resp.tokensIn, 5);
  assert.equal(resp.tokensOut, 2);
  assert.deepEqual(validateFile(s.out), []);
});

test("records a streamed OpenAI response and still streams to the client", async () => {
  const s = await setup();
  const r = await post(s.port, "/v1/chat/completions", { model: "gpt-x", stream: true, messages: [{ role: "user", content: "stream" }] });
  const text = await r.text();
  assert.ok(text.includes("[DONE]"));
  await s.done();
  const ev = read(s.out);
  assert.equal(ev.find((e) => e.type === "response").text, "Hello");
  const tc = ev.find((e) => e.type === "tool_call");
  assert.equal(tc.name, "get_time");
  assert.deepEqual(tc.args, { tz: "UTC" });
  assert.equal(ev.find((e) => e.type === "response").tokensOut, 3);
});

test("records an Anthropic message with a tool_use block", async () => {
  const s = await setup();
  await post(s.port, "/v1/messages", { model: "claude-x", messages: [{ role: "user", content: [{ type: "text", text: "salut" }] }] });
  await s.done();
  const ev = read(s.out);
  assert.equal(ev.find((e) => e.type === "prompt").text, "salut");
  assert.equal(ev.find((e) => e.type === "tool_call").name, "search");
  assert.equal(ev.find((e) => e.type === "response").text, "Bonjour");
});

test("records upstream errors and passes the status through", async () => {
  const s = await setup();
  const r = await post(s.port, "/v1/other", { messages: [{ role: "user", content: "x" }] });
  assert.equal(r.status, 429);
  await s.done();
  assert.ok(read(s.out).find((e) => e.type === "error").message.includes("rate limited"));
});

test("parseSse handles Anthropic streaming events", () => {
  const raw = [
    'event: message_start', 'data: {"type":"message_start","message":{"model":"claude-x","usage":{"input_tokens":11}}}', '',
    'data: {"type":"content_block_start","index":0,"content_block":{"type":"text"}}', '',
    'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}', '',
    'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","name":"calc"}}', '',
    'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"a\\":1}"}}', '',
    'data: {"type":"message_delta","usage":{"output_tokens":6}}', '',
  ].join("\n");
  const p = parseSse(raw);
  assert.equal(p.text, "Hi");
  assert.equal(p.tokensIn, 11);
  assert.equal(p.tokensOut, 6);
  assert.deepEqual(p.tools, [{ name: "calc", args: { a: 1 } }]);
});

test("computes costUsd in proxy mode from the price table", async () => {
  const up = fakeUpstream();
  const upPort = await listen(up.server);
  const out = join(mkdtempSync(join(tmpdir(), "bbx-")), "c.bbx");
  const proxy = createProxy({ target: `http://127.0.0.1:${upPort}`, out, prices: { "gpt-x": { input: 1000000, output: 2000000 } }, free: false });
  const port = await listen(proxy);
  await post(port, "/v1/chat/completions", { model: "gpt-x", messages: [{ role: "user", content: "hello" }] });
  await close(proxy);
  await close(up.server);
  const resp = read(out).find((e) => e.type === "response");
  // 5 in * $1/token + 2 out * $2/token
  assert.equal(resp.costUsd, 9);
  assert.deepEqual(validateFile(out), []);
});

test("requestItems takes system prompt, new user text and tool results since the last assistant turn", () => {
  const items = requestItems({
    messages: [
      { role: "system", content: "Be brief." },
      { role: "user", content: "old question" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "f", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", content: "{\"ok\":true}" },
      { role: "user", content: "thanks, now?" },
    ],
  });
  assert.deepEqual(items, [
    { kind: "system", text: "Be brief." },
    { kind: "tool_result", id: "c1", result: { ok: true } },
    { kind: "prompt", text: "thanks, now?" },
  ]);
  const an = requestItems({
    system: [{ type: "text", text: "You are Claude." }],
    messages: [
      { role: "user", content: "q" },
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "search", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "result text" }] },
    ],
  });
  assert.deepEqual(an, [
    { kind: "system", text: "You are Claude." },
    { kind: "tool_result", id: "t1", result: "result text" },
  ]);
});

test("proxy records system prompt once, and tool results with the name of the call", async () => {
  const s = await setup();
  await post(s.port, "/v1/messages", { model: "claude-x", system: "Sys.", messages: [{ role: "user", content: "hi" }] });
  await post(s.port, "/v1/messages", { model: "claude-x", system: "Sys.", messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "x" }, { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "found" }] }] });
  await s.done();
  const ev = read(s.out);
  assert.equal(ev.filter((e) => e.type === "prompt" && e.role === "system").length, 1);
  assert.equal(ev.find((e) => e.type === "prompt" && e.role === "system").text, "Sys.");
  const tr = ev.find((e) => e.type === "tool_result");
  assert.equal(tr.result, "found");
  assert.deepEqual(validateFile(s.out), []);
});

test("SseParser gives the same result when fed one character at a time", () => {
  const raw = 'data: {"model":"m","choices":[{"delta":{"content":"Hé"}}]}\n\ndata: {"choices":[{"delta":{"content":"llo"}}],"usage":{"prompt_tokens":3,"completion_tokens":2,"cost":0.0005}}\n\ndata: [DONE]\n\n';
  const p = new SseParser();
  for (const ch of raw) p.feed(ch);
  const a = p.finish();
  assert.deepEqual(a, parseSse(raw));
  assert.equal(a.text, "Héllo");
  assert.equal(a.cost, 0.0005);
});

test("uses the cost the upstream reports (OpenRouter) over the price table", async () => {
  const up = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ model: "openai/gpt-4o", choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.1234 } }));
    });
  });
  const upPort = await listen(up);
  const out = join(mkdtempSync(join(tmpdir(), "bbx-")), "or.bbx");
  const proxy = createProxy({ target: `http://127.0.0.1:${upPort}`, out, free: false });
  const port = await listen(proxy);
  await post(port, "/v1/chat/completions", { model: "openai/gpt-4o", messages: [{ role: "user", content: "x" }] });
  await close(proxy);
  await close(up);
  assert.equal(read(out).find((e) => e.type === "response").costUsd, 0.1234);
});

test("a local target (Ollama) is recorded as free", async () => {
  const s = await setup();
  await post(s.port, "/v1/chat/completions", { model: "llama3", messages: [{ role: "user", content: "x" }] });
  await s.done();
  assert.equal(read(s.out).find((e) => e.type === "response").costUsd, 0);
});

test("budget: warns near the limit and refuses requests once it is reached", async () => {
  const up = fakeUpstream();
  const upPort = await listen(up.server);
  const out = join(mkdtempSync(join(tmpdir(), "bbx-")), "b.bbx");
  const warnings: string[] = [];
  // each call costs 5 in * $1 + 2 out * $2 = $9 with this table
  const proxy = createProxy({ target: `http://127.0.0.1:${upPort}`, out, prices: { "gpt-x": { input: 1000000, output: 2000000 } }, free: false, budgetUsd: 20, onWarn: (m) => warnings.push(m) });
  const port = await listen(proxy);
  const body = { model: "gpt-x", messages: [{ role: "user", content: "hello" }] };
  assert.equal((await post(port, "/v1/chat/completions", body)).status, 200); // $9
  assert.equal((await post(port, "/v1/chat/completions", body)).status, 200); // $18, over 80%
  assert.equal(warnings.length, 1);
  assert.equal((await post(port, "/v1/chat/completions", body)).status, 200); // $27, now over
  const refused = await post(port, "/v1/chat/completions", body);
  assert.equal(refused.status, 429);
  assert.equal(((await refused.json()) as any).error.type, "budget_exceeded");
  await close(proxy);
  await close(up.server);
  assert.equal(up.seen.length, 3);
  const ev = read(out);
  assert.ok(ev.some((e) => e.type === "error" && /budget/.test(e.message)));
  assert.ok(warnings.some((w) => /reached/.test(w)));
  assert.deepEqual(validateFile(out), []);
});

test("budget: warns once when a model has no known price", async () => {
  const up = fakeUpstream();
  const upPort = await listen(up.server);
  const out = join(mkdtempSync(join(tmpdir(), "bbx-")), "u.bbx");
  const warnings: string[] = [];
  const proxy = createProxy({ target: `http://127.0.0.1:${upPort}`, out, free: false, budgetUsd: 1, onWarn: (m) => warnings.push(m) });
  const port = await listen(proxy);
  const body = { model: "gpt-x", messages: [{ role: "user", content: "hello" }] };
  await post(port, "/v1/chat/completions", body);
  await post(port, "/v1/chat/completions", body);
  await close(proxy);
  await close(up.server);
  assert.equal(warnings.filter((w) => /no price known/.test(w)).length, 1);
});

test("proxy records tool definitions once and validates", async () => {
  const s = await setup();
  const defs = [{ type: "function", function: { name: "get_time", parameters: { type: "object", properties: {} } } }];
  await post(s.port, "/v1/chat/completions", { model: "gpt-x", tools: defs, messages: [{ role: "user", content: "a" }] });
  await post(s.port, "/v1/chat/completions", { model: "gpt-x", tools: defs, messages: [{ role: "user", content: "b" }] });
  await s.done();
  const ev = read(s.out);
  assert.equal(ev.filter((e) => e.type === "tools").length, 1);
  assert.deepEqual(ev.find((e) => e.type === "tools").defs, defs);
  assert.deepEqual(validateFile(s.out), []);
});

test("proxy refuses to overwrite an existing recording without force", () => {
  const out = join(mkdtempSync(join(tmpdir(), "bbx-")), "x.bbx");
  createProxy({ target: "http://127.0.0.1:1", out }).close();
  assert.throws(() => createProxy({ target: "http://127.0.0.1:1", out }), /already exists/);
  createProxy({ target: "http://127.0.0.1:1", out, force: true }).close();
});
