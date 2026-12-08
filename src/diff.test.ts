import { test } from "node:test";
import assert from "node:assert/strict";
import { diffSessions, Ev } from "./diff.js";

const mk = (items: Partial<Ev>[]): Ev[] => items.map((e, i) => ({ seq: i, t: `2026-01-01T00:00:0${i}.000Z`, type: "prompt", ...e }) as Ev);

test("identical steps with different timestamps are the same", () => {
  const a = mk([{ type: "prompt", text: "hi" }, { type: "tool_call", name: "x", args: { a: 1 } }]);
  const b = a.map((e) => ({ ...e, t: "2030-01-01T00:00:00.000Z" }));
  assert.equal(diffSessions(a, b).identical, true);
});

test("finds an inserted and a changed step", () => {
  const a = mk([{ type: "prompt", text: "hi" }, { type: "tool_call", name: "x", args: { a: 1 } }, { type: "response", text: "ok" }]);
  const b = mk([{ type: "prompt", text: "hi" }, { type: "error", message: "boom" }, { type: "tool_call", name: "x", args: { a: 2 } }, { type: "response", text: "ok" }]);
  const r = diffSessions(a, b);
  assert.equal(r.identical, false);
  assert.deepEqual(r.lines.map((l) => l.op), ["=", "-", "+", "+", "="]);
  assert.equal(r.b.errors, 1);
  assert.equal(r.a.errors, 0);
});

test("sums tokens and cost", () => {
  const a = mk([{ type: "response", text: "a", tokensIn: 10, tokensOut: 5, costUsd: 0.5 }, { type: "response", text: "b", tokensIn: 1, tokensOut: 1, costUsd: 0.25 }]);
  const r = diffSessions(a, []);
  assert.equal(r.a.tokensIn, 11);
  assert.equal(r.a.costUsd, 0.75);
});
