import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forkSession } from "./fork.js";
import { validateFile } from "./validate.js";
import type { Ev } from "./diff.js";

const events = [
  { v: 1, seq: 0, t: "2026-01-01T00:00:00.000Z", type: "session_start", agent: "a", meta: { x: 1 } },
  { v: 1, seq: 1, t: "2026-01-01T00:00:01.000Z", type: "prompt", role: "system", text: "Be brief." },
  { v: 1, seq: 2, t: "2026-01-01T00:00:02.000Z", type: "prompt", text: "capital of France?" },
  { v: 1, seq: 3, t: "2026-01-01T00:00:03.000Z", type: "response", text: "Paris.", model: "m1" },
  { v: 1, seq: 4, t: "2026-01-01T00:00:04.000Z", type: "session_end" },
] as unknown as Ev[];

const read = (p: string) => readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const tmp = (n: string) => join(mkdtempSync(join(tmpdir(), "bbx-")), n);

test("fork rewinds, replaces the user message, and writes a valid file", async () => {
  const out = tmp("f.bbx");
  const r = await forkSession(events, { at: 2, edit: "capital of Spain?", out });
  assert.equal(r.kept, 2);
  const ev = read(out);
  assert.deepEqual(ev.map((e) => e.type), ["session_start", "prompt", "prompt", "session_end"]);
  assert.equal(ev[2].text, "capital of Spain?");
  assert.equal(ev[0].meta.forkedFromSeq, 2);
  assert.equal(ev[0].meta.x, 1);
  assert.deepEqual(validateFile(out), []);
});

test("fork with --run asks the model with the rewound history and appends its reply", async () => {
  const out = tmp("g.bbx");
  let sent: any;
  const fetchFn = (async (_u: any, init: any) => {
    sent = JSON.parse(init.body);
    return new Response(JSON.stringify({ model: "m1", choices: [{ message: { content: "Madrid." } }], usage: { prompt_tokens: 5, completion_tokens: 1 } }), { status: 200 });
  }) as any;
  const r = await forkSession(events, { at: 3, out, run: { target: "http://x", fetchFn } });
  assert.equal(r.reply, "Madrid.");
  assert.deepEqual(sent.messages.map((m: any) => m.role), ["system", "user"]);
  assert.equal(sent.model, "m1");
  const ev = read(out);
  assert.equal(ev[ev.length - 2].text, "Madrid.");
  assert.deepEqual(validateFile(out), []);
});

test("fork rejects a bad position", async () => {
  await assert.rejects(forkSession(events, { at: 0, out: tmp("x.bbx") }), /--at must be/);
  await assert.rejects(forkSession(events, { at: 99, out: tmp("x.bbx") }), /--at must be/);
});
