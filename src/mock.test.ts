import { test } from "node:test";
import assert from "node:assert/strict";
import { AddressInfo } from "node:net";
import { Server } from "node:http";
import { buildPlan, createMock } from "./mock.js";
import { parseSse } from "./proxy.js";
import type { Ev } from "./diff.js";

const ev = (items: any[]): Ev[] => items.map((e, i) => ({ v: 1, seq: i, t: "2026-01-01T00:00:00.000Z", ...e })) as Ev[];
const events = ev([
  { type: "session_start", agent: "a" },
  { type: "prompt", text: "hi" },
  { type: "tool_call", name: "lookup", args: { q: "a", n: 1 }, id: "c1" },
  { type: "response", text: "", model: "m1", tokensIn: 5, tokensOut: 2 },
  { type: "tool_result", name: "lookup", result: { found: true } },
  { type: "response", text: "All done.", model: "m1" },
  { type: "session_end" },
]);

const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));
const post = (port: number, path: string, body: unknown) => fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("plan attaches tool calls to the next reply", () => {
  const p = buildPlan(events);
  assert.equal(p.steps.length, 2);
  assert.equal(p.steps[0].calls[0].id, "c1");
  assert.equal(p.results[0].name, "lookup");
  assert.deepEqual(p.results[0].args, { q: "a", n: 1 });
});

test("mock serves OpenAI replies in order, then refuses", async () => {
  const s = createMock({ plan: buildPlan(events) });
  const port = await listen(s);
  const a: any = await (await post(port, "/v1/chat/completions", { model: "x", messages: [] })).json();
  assert.equal(a.choices[0].message.tool_calls[0].function.name, "lookup");
  assert.equal(JSON.parse(a.choices[0].message.tool_calls[0].function.arguments).n, 1);
  assert.equal(a.choices[0].finish_reason, "tool_calls");
  const b: any = await (await post(port, "/v1/chat/completions", { messages: [] })).json();
  assert.equal(b.choices[0].message.content, "All done.");
  const c = await post(port, "/v1/chat/completions", {});
  assert.equal(c.status, 409);
  s.close();
});

test("mock streams, speaks Anthropic, and the proxy parser reads it back", async () => {
  const s = createMock({ plan: buildPlan(events), onExhausted: "loop" });
  const port = await listen(s);
  const raw = await (await post(port, "/v1/chat/completions", { stream: true })).text();
  const p = parseSse(raw);
  assert.equal(p.tools[0].name, "lookup");
  assert.deepEqual(p.tools[0].args, { q: "a", n: 1 });
  const an: any = await (await post(port, "/v1/messages", {})).json();
  assert.equal(an.content[0].text, "All done.");
  const raw2 = await (await post(port, "/v1/messages", { stream: true })).text();
  assert.equal(parseSse(raw2).text, "");
  s.close();
});

test("mock serves recorded tool results by arguments", async () => {
  const s = createMock({ plan: buildPlan(events) });
  const port = await listen(s);
  const ok: any = await (await post(port, "/__blackreel/tool", { name: "lookup", args: { n: 1, q: "a" } })).json();
  assert.deepEqual(ok.result, { found: true });
  assert.equal(ok.matchedArgs, true);
  assert.equal((await post(port, "/__blackreel/tool", { name: "nope", args: {} })).status, 404);
  s.close();
});
