import test from "node:test";
import assert from "node:assert/strict";
import { groupRuns, rank, systemPromptOf, promptId, formatRanking } from "./prompts.js";

const T = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const run = (sys: string | null, errors: number, cost = 0.01) => {
  const ev: any[] = [{ seq: 0, t: T(0), type: "session_start" }];
  if (sys !== null) ev.push({ seq: 1, t: T(1), type: "prompt", role: "system", text: sys });
  ev.push({ seq: 2, t: T(2), type: "prompt", text: "hi" });
  for (let i = 0; i < errors; i++) ev.push({ seq: 3 + i, t: T(3 + i), type: "error", message: "boom " + i });
  ev.push({ seq: 20, t: T(10), type: "response", text: "ok", tokensIn: 10, tokensOut: 5, costUsd: cost });
  return { file: `${sys}-${errors}.bbx`, events: ev };
};

test("whitespace differences do not split a prompt group", () => {
  assert.equal(systemPromptOf(run("be   brief\n", 0).events), "be brief");
  const g = groupRuns([run("be brief", 0), run("be  brief ", 0)]);
  assert.equal(g.length, 1);
  assert.equal(g[0].runs, 2);
});

test("runs without a system prompt form their own group", () => {
  const g = groupRuns([run(null, 0), run("a", 0)]);
  assert.equal(g.length, 2);
  assert.ok(g.some((x) => x.id === "none" && x.text === null));
  assert.equal(promptId(null), "none");
});

test("ranking puts the version with fewer problems first and is stable", () => {
  const g = groupRuns([run("A", 2), run("A", 1), run("B", 0), run("B", 0), run("B", 1)]);
  const r = rank(g);
  assert.equal(r[0].text, "B");
  assert.equal(r[0].badRuns, 1);
  assert.equal(r[1].badRuns, 2);
  assert.deepEqual(rank(g).map((x) => x.id), r.map((x) => x.id));
  assert.equal(rank(g, "cost").length, 2);
});

test("output shows counts, a small-sample warning, and Arabic works", () => {
  const g = rank(groupRuns([run("A", 1)]));
  assert.match(formatRanking(g), /runs: 1.*\n.*few runs/s);
  assert.match(formatRanking(g, "ar"), /التشغيلات: 1/);
});
