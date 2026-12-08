import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shrink, holds } from "./shrink.js";
import { buildReport } from "./report.js";
import { chainOf, signFile, verifyChain } from "./sign.js";
import { validateFile } from "./validate.js";
import type { Ev } from "./diff.js";

const ev = (items: any[]): Ev[] => items.map((e, i) => ({ v: 1, seq: i, t: "2026-01-01T00:00:00.000Z", ...e })) as Ev[];

test("shrink keeps only what the predicate needs, and keeps start and end", () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ type: "prompt", text: `m${i}` }));
  const events = ev([{ type: "session_start", agent: "a" }, ...many.slice(0, 120), { type: "error", message: "Boom 42" }, ...many.slice(120), { type: "session_end" }]);
  const small = shrink(events, { errorMatches: /boom/i });
  assert.deepEqual(small.map((e) => e.type), ["session_start", "error", "session_end"]);
  assert.deepEqual(small.map((e) => e.seq), [0, 1, 2]);
  assert.deepEqual(shrink(events, { errorMatches: /boom/i }), small);
});

test("shrink with a finding keeps the three loop calls and removes the rest", () => {
  const noise = Array.from({ length: 30 }, (_, i) => ({ type: "prompt", text: `n${i}` }));
  const call = { type: "tool_call", name: "s", args: { q: 1 } };
  const events = ev([{ type: "session_start", agent: "a" }, ...noise, call, ...noise, call, ...noise, call, { type: "session_end" }]);
  const small = shrink(events, { finding: "loop" });
  assert.equal(small.length, 5);
  assert.ok(holds(small, { finding: "loop" }));
});

test("shrink refuses when the predicate is false to begin with", () => {
  assert.throws(() => shrink(ev([{ type: "session_start", agent: "a" }]), { errorMatches: /x/ }), /already false/);
});

test("report totals sessions, tools and problems", () => {
  const a = ev([{ type: "session_start", agent: "a" }, { type: "tool_call", name: "t", args: {} }, { type: "response", text: "x", costUsd: 0.5 }, { type: "error", message: "oops" }]);
  const b = ev([{ type: "session_start", agent: "a" }, { type: "tool_call", name: "t", args: {} }, { type: "response", text: "y", costUsd: 0.25 }]);
  const r = buildReport([{ file: "a", events: a }, { file: "b", events: b }]);
  assert.equal(r.totals.sessions, 2);
  assert.equal(r.totals.costUsd, 0.75);
  assert.deepEqual(r.tools, [{ name: "t", calls: 2 }]);
  assert.deepEqual(r.findings, [{ code: "error", sessions: 1 }]);
  assert.equal(r.costliest[0].file, "a");
});

test("sign detects edits; a keyed chain cannot be recomputed without the key", () => {
  const dir = mkdtempSync(join(tmpdir(), "bbx-"));
  const f = join(dir, "s.bbx");
  const text = '{"v":1,"seq":0}\n{"v":1,"seq":1}\n';
  writeFileSync(f, text);
  const c = signFile(f);
  assert.equal(verifyChain(f, c).ok, true);
  writeFileSync(f, '{"v":1,"seq":0}\n{"v":1,"seq":9}\n');
  assert.equal(verifyChain(f, c).ok, false);
  writeFileSync(f, text);
  const k = signFile(f, "secret");
  assert.equal(verifyChain(f, k, "secret").ok, true);
  assert.equal(verifyChain(f, k, "other").ok, false);
  assert.equal(verifyChain(f, k).ok, false);
  assert.notEqual(chainOf(text, "secret").head, chainOf(text).head);
  writeFileSync(f, '{"v":1,"seq":0}\n');
  assert.match(verifyChain(f, c).reason ?? "", /line count/);
});
