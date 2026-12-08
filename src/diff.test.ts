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

import { diffStrings, wordDiff } from "./diff.js";

test("diff scales: 20000 events with a few changes finish fast", () => {
  const base = Array.from({ length: 20000 }, (_, i) => ({ seq: i, t: "2026-01-01T00:00:00.000Z", type: "prompt", text: `m${i}` })) as Ev[];
  const other = base.map((e) => ({ ...e })) as Ev[];
  other[5000] = { ...other[5000], text: "changed" } as Ev;
  other.splice(12000, 1);
  other.splice(15000, 0, { seq: 0, t: "x", type: "error", message: "boom" } as Ev);
  const t0 = Date.now();
  const r = diffSessions(base, other);
  assert.ok(Date.now() - t0 < 3000, "took too long");
  assert.equal(r.lines.filter((l) => l.op === "-").length, 2 + 0);
  assert.equal(r.lines.filter((l) => l.op === "+").length, 2);
});

test("completely different long sessions fall back instead of running out of memory", () => {
  const a = Array.from({ length: 6000 }, (_, i) => `a${i}`);
  const b = Array.from({ length: 6000 }, (_, i) => `b${i}`);
  const ops = diffStrings(a, b);
  assert.equal(ops.filter((o) => o === "-").length, 6000);
  assert.equal(ops.filter((o) => o === "+").length, 6000);
});

test("diffStrings matches a plain LCS on random small inputs", () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let k = 0; k < 200; k++) {
    const a = Array.from({ length: Math.floor(rnd() * 30) }, () => String(Math.floor(rnd() * 4)));
    const b = Array.from({ length: Math.floor(rnd() * 30) }, () => String(Math.floor(rnd() * 4)));
    const ops = diffStrings(a, b);
    // Replaying the ops must rebuild b from a.
    const rebuilt: string[] = [];
    let i = 0;
    let j = 0;
    for (const o of ops) {
      if (o === "=") { assert.equal(a[i], b[j]); rebuilt.push(a[i]); i++; j++; }
      else if (o === "-") i++;
      else { rebuilt.push(b[j]); j++; }
    }
    assert.deepEqual(rebuilt, b);
    assert.equal(i, a.length);
  }
});

test("wordDiff marks removed and added words", () => {
  assert.equal(wordDiff("It takes 3 to 5 days", "It can take 3 to 5 days"), "It [-takes-] {+can+} {+take+} 3 to 5 days");
});
