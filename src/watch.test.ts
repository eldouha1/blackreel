import test from "node:test";
import assert from "node:assert/strict";
import { Watcher, liveRules } from "./watch.js";

const ev = (seq: number, type: string, extra: any = {}) => ({ seq, t: "2026-01-01T00:00:00Z", type, ...extra });

test("watch alerts once when a cost rule breaks", () => {
  const w = new Watcher([{ rule: "max_cost_usd", value: 0.01 }]);
  assert.deepEqual(w.push([ev(1, "session_start"), ev(2, "response", { content: "a", costUsd: 0.005 })]), []);
  const a = w.push([ev(3, "response", { content: "b", costUsd: 0.02 })]);
  assert.equal(a.length, 1);
  assert.match(a[0], /RULE BROKEN\s+max_cost_usd/);
  assert.deepEqual(w.push([ev(4, "response", { content: "c", costUsd: 0.02 })]), []);
  assert.equal(w.violations, 1);
});

test("watch raises a diagnose finding once", () => {
  const w = new Watcher();
  const a = w.push([ev(1, "error", { message: "429 rate limited" })]);
  assert.equal(a.length, 1);
  assert.deepEqual(w.push([ev(2, "prompt", { content: "x" })]), []);
});

test("final-state rules are skipped, not guessed", () => {
  const r = liveRules([{ rule: "must_call", tool: "x" }, { rule: "no_error" }, { rule: "response_matches", regex: "a" }]);
  assert.equal(r.live.length, 1);
  assert.deepEqual(r.skipped, ["must_call", "response_matches"]);
});
