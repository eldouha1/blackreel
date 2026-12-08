import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Recorder } from "./recorder.js";
import { validateFile } from "./validate.js";

function tmpFile() {
  return join(mkdtempSync(join(tmpdir(), "bbx-")), "s.bbx");
}
const read = (p: string) => readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

test("records events in order with increasing seq", () => {
  const f = tmpFile();
  const r = new Recorder(f, { agent: "t" });
  r.prompt("hi");
  r.response("yo", { costUsd: 0.01 });
  r.close();
  const ev = read(f);
  assert.deepEqual(ev.map((e) => e.type), ["session_start", "prompt", "response", "session_end"]);
  assert.deepEqual(ev.map((e) => e.seq), [0, 1, 2, 3]);
  assert.equal(ev[2].costUsd, 0.01);
  assert.deepEqual(validateFile(f), []);
});

test("wrap records result and duration", async () => {
  const f = tmpFile();
  const r = new Recorder(f, { agent: "t" });
  const out = await r.wrap("add", { a: 1 }, () => 3);
  r.close();
  assert.equal(out, 3);
  const res = read(f).find((e) => e.type === "tool_result");
  assert.equal(res.result, 3);
  assert.equal(typeof res.durationMs, "number");
});

test("wrap records the error and re-throws it", async () => {
  const f = tmpFile();
  const r = new Recorder(f, { agent: "t" });
  await assert.rejects(() => r.wrap("bad", {}, () => { throw new Error("boom"); }), /boom/);
  r.close();
  assert.equal(read(f).find((e) => e.type === "error").message, "boom");
});

test("validator reports bad files", () => {
  const f = tmpFile();
  new Recorder(f, { agent: "t" });
  fs.appendFileSync(f, "not json\n");
  const problems = validateFile(f);
  assert.ok(problems.some((p) => p.includes("invalid JSON")));
});

test("recorder refuses to overwrite an existing file unless asked", () => {
  const f = join(mkdtempSync(join(tmpdir(), "bbx-")), "keep.bbx");
  new Recorder(f, { agent: "t" }).close();
  assert.throws(() => new Recorder(f, { agent: "t" }), /already exists/);
  new Recorder(f, { agent: "t", overwrite: true }).close();
});
