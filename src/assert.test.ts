import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRules, validateRules } from "./assert.js";
import type { Ev } from "./diff.js";

const ev = (items: any[]): Ev[] => items.map((e, i) => ({ v: 1, seq: i, t: new Date(Date.UTC(2026, 0, 1, 0, 0, i * 10)).toISOString(), ...e })) as Ev[];
const events = ev([
  { type: "session_start", agent: "a" },
  { type: "tool_call", name: "pay", args: {} },
  { type: "tool_call", name: "pay", args: { x: 1 } },
  { type: "response", text: "Refunded. Order #1", costUsd: 0.3, tokensIn: 100, tokensOut: 20 },
  { type: "session_end" },
]);

test("rules pass and fail with details", () => {
  const r = checkRules(events, [
    { rule: "no_error" },
    { rule: "max_cost_usd", value: 0.25 },
    { rule: "max_calls", tool: "pay", value: 1 },
    { rule: "max_calls", value: 2 },
    { rule: "never_call", tool: "delete" },
    { rule: "must_call", tool: "pay" },
    { rule: "max_duration_s", value: 60 },
    { rule: "max_duration_s", value: 20 },
    { rule: "response_matches", regex: "refunded" },
    { rule: "response_not_matches", regex: "sorry" },
    { rule: "no_finding" },
    { rule: "max_tokens_in", value: 99 },
  ]);
  assert.deepEqual(r.map((x) => x.ok), [true, false, false, true, true, true, true, false, true, true, true, false]);
  assert.equal(r[1].detail, "$0.3000");
});

test("a finding makes no_finding fail", () => {
  const e = ev([{ type: "error", message: "429 rate limit" }]);
  const r = checkRules(e, [{ rule: "no_finding", code: "rate_limit" }, { rule: "no_error" }]);
  assert.deepEqual(r.map((x) => x.ok), [false, false]);
});

test("rules files are validated", () => {
  assert.deepEqual(validateRules([{ rule: "no_error" }]), []);
  assert.equal(validateRules({}).length, 1);
  assert.match(validateRules([{ rule: "nope" }])[0], /unknown rule/);
  assert.match(validateRules([{ rule: "max_cost_usd" }])[0], /value/);
  assert.match(validateRules([{ rule: "response_matches", regex: "(" }])[0], /regular expression/);
});
