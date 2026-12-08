import { test } from "node:test";
import assert from "node:assert/strict";
import { diagnose, describe } from "./diagnose.js";
import type { Ev } from "./diff.js";

const ev = (items: any[]): Ev[] => items.map((e, i) => ({ v: 1, seq: i, t: "2026-01-01T00:00:00.000Z", ...e })) as Ev[];

test("finds a loop of identical tool calls, ignoring argument key order", () => {
  const f = diagnose(ev([
    { type: "tool_call", name: "search", args: { q: "a", n: 1 } },
    { type: "tool_call", name: "search", args: { n: 1, q: "a" } },
    { type: "tool_call", name: "search", args: { q: "a", n: 1 } },
  ]));
  assert.equal(f.length, 1);
  assert.equal(f[0].code, "loop");
  assert.equal(f[0].params.times, 3);
});

test("two identical calls are not a loop", () => {
  assert.deepEqual(diagnose(ev([{ type: "tool_call", name: "a", args: {} }, { type: "tool_call", name: "a", args: {} }])), []);
});

test("rate limit followed by a retry, and context overflow", () => {
  const f = diagnose(ev([
    { type: "error", message: "upstream 429: Rate limit reached" },
    { type: "tool_call", name: "x", args: {} },
    { type: "error", message: "This model's maximum context length is 8192 tokens" },
  ]));
  assert.deepEqual(f.map((x) => x.code), ["rate_limit", "context_overflow"]);
  assert.equal(f[0].params.retried, "yes");
});

test("unknown tool and bad arguments need recorded definitions", () => {
  const defs = { type: "tools", defs: [{ name: "lookup", input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } }] };
  const f = diagnose(ev([defs, { type: "tool_call", name: "lookup", args: { user: 1 } }, { type: "tool_call", name: "nope", args: {} }]));
  assert.deepEqual(f.map((x) => x.code), ["bad_tool_args", "unknown_tool"]);
  assert.match(String(f[0].params.detail), /unknown argument user; missing id/);
  assert.deepEqual(diagnose(ev([{ type: "tool_call", name: "nope", args: {} }])), []);
});

test("cost spike needs 4+ priced replies", () => {
  const r = (c: number) => ({ type: "response", text: "x", costUsd: c });
  assert.equal(diagnose(ev([r(0.01), r(0.01), r(0.01), r(0.2)]))[0].code, "cost_spike");
  assert.deepEqual(diagnose(ev([r(0.01), r(0.01), r(0.2)])), []);
});

test("plain error is reported, and both languages produce text", () => {
  const f = diagnose(ev([{ type: "error", message: "boom" }]));
  assert.equal(f[0].code, "error");
  assert.match(describe(f[0], "en"), /boom/);
  assert.match(describe(f[0], "ar"), /boom/);
  assert.match(describe(f[0], "ar"), /[\u0600-\u06FF]/);
});
