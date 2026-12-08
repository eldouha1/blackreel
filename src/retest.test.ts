import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTest, similarity } from "./retest.js";
import { validateFile } from "./validate.js";
import type { Ev } from "./diff.js";

const ev = (items: Partial<Ev>[]): Ev[] => items.map((e, i) => ({ seq: i, t: "2026-01-01T00:00:00.000Z", type: "prompt", ...e }) as Ev);

const session = ev([
  { type: "session_start", agent: "a" },
  { type: "prompt", role: "system", text: "Be brief." },
  { type: "prompt", text: "capital of France?" },
  { type: "response", text: "Paris.", model: "m1" },
  { type: "prompt", text: "and Spain?" },
  { type: "tool_call", name: "lookup", args: { q: "spain" }, id: "c9" },
  { type: "response", text: "", model: "m1" },
  { type: "tool_result", name: "lookup", result: { capital: "Madrid" } },
  { type: "response", text: "Madrid.", model: "m1" },
]);

function fakeFetch(answer: (messages: any[]) => string, seen: any[] = []): typeof fetch {
  return (async (_url: any, init: any) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    return new Response(JSON.stringify({ model: body.model, choices: [{ message: { content: answer(body.messages) } }], usage: { prompt_tokens: 4, completion_tokens: 2 } }), { status: 200 });
  }) as any;
}

test("similarity ignores case and order", () => {
  assert.equal(similarity("Hello World", "world hello"), 1);
  assert.equal(similarity("a b", "c d"), 0);
});

test("same answers pass, tool steps are skipped, history carries system prompt and tool messages", async () => {
  const seen: any[] = [];
  const r = await runTest(session, { target: "http://x", fetchFn: fakeFetch((m) => (m[m.length - 1].content === "capital of France?" ? "Paris." : "Madrid."), seen) });
  assert.equal(r.changed, 0);
  assert.equal(r.same, 2);
  assert.equal(r.skipped, 1);
  assert.equal(seen[0].messages[0].role, "system");
  assert.equal(seen[0].temperature, 0);
  const last = seen[1].messages;
  assert.equal(last.find((m: any) => m.role === "tool").tool_call_id, "c9");
  assert.ok(last.find((m: any) => m.tool_calls)?.tool_calls[0].function.name === "lookup");
});

test("a changed answer is reported, --similar can accept a close one", async () => {
  const f = fakeFetch(() => "The capital is Paris.");
  const strict = await runTest(session, { target: "http://x", fetchFn: f });
  assert.ok(strict.changed >= 1);
  const loose = await runTest(session, { target: "http://x", fetchFn: fakeFetch(() => "Paris. Yes"), similar: 0.4 });
  assert.equal(loose.steps.find((s) => s.seq === 3)?.status, "same");
});

test("replace and system override change what is sent", async () => {
  const seen: any[] = [];
  await runTest(session, { target: "http://x", fetchFn: fakeFetch(() => "x", seen), replace: [["France", "Italy"]], system: "Be verbose." });
  assert.equal(seen[0].messages[0].content, "Be verbose.");
  assert.equal(seen[0].messages[1].content, "capital of Italy?");
});

test("http errors are counted and the new run can be written and validated", async () => {
  const bad = (async () => new Response("nope", { status: 500 })) as any;
  const out = join(mkdtempSync(join(tmpdir(), "bbx-")), "n.bbx");
  const r = await runTest(session, { target: "http://x", fetchFn: bad, out });
  assert.equal(r.errors, 2);
  assert.deepEqual(validateFile(out), []);
  const out2 = join(mkdtempSync(join(tmpdir(), "bbx-")), "n2.bbx");
  await runTest(session, { target: "http://x", fetchFn: fakeFetch(() => "Paris."), out: out2 });
  assert.deepEqual(validateFile(out2), []);
});

test("tool steps are tested when the recording has tool definitions", async () => {
  const withDefs = ev([
    { type: "session_start", agent: "a" },
    { type: "tools", defs: [{ name: "lookup", description: "d", input_schema: { type: "object", properties: { q: { type: "string" } } } }] } as any,
    { type: "prompt", text: "capital of Spain?" },
    { type: "tool_call", name: "lookup", args: { q: "spain", n: 1 }, id: "c1" },
    { type: "response", text: "", model: "m1" },
    { type: "tool_result", name: "lookup", result: "Madrid" },
    { type: "response", text: "Madrid.", model: "m1" },
  ]);
  const seen: any[] = [];
  const mk = (calls: any[]): typeof fetch => (async (_u: any, init: any) => {
    const b = JSON.parse(init.body);
    seen.push(b);
    const last = b.messages[b.messages.length - 1];
    const msg = last.role === "tool" ? { content: "Madrid." } : { content: null, tool_calls: calls };
    return new Response(JSON.stringify({ model: "m1", choices: [{ message: msg }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
  }) as any;
  const same = await runTest(withDefs, { target: "http://x", fetchFn: mk([{ id: "z", function: { name: "lookup", arguments: JSON.stringify({ n: 1, q: "spain" }) } }], ) });
  assert.equal(same.skipped, 0);
  assert.equal(same.changed, 0);
  assert.equal(same.same, 2);
  assert.equal(seen[0].tools[0].function.name, "lookup");
  const diff = await runTest(withDefs, { target: "http://x", fetchFn: mk([{ id: "z", function: { name: "lookup", arguments: JSON.stringify({ q: "portugal" }) } }]) });
  assert.equal(diff.changed, 1);
  assert.match(diff.steps[0].reason ?? "", /tool calls differ/);
});
