import { test } from "node:test";
import assert from "node:assert/strict";
import { PATH_RULE, redactEvent, DEFAULT_RULES as DR } from "./redact.js";
import { cleanStack, Recorder } from "./recorder.js";
import { mkdtempSync, readFileSync as rf } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("path rule hides the user folder only", () => {
  const e = redactEvent({ s: "at /home/ana/work/app.js:1 and /Users/bob/x and C:\\Users\\cy\\y" }, [PATH_RULE]);
  assert.equal(e.s, "at [REDACTED:path]/work/app.js:1 and [REDACTED:path]/x and [REDACTED:path]\\y");
});

test("cleanStack drops the working folder", () => {
  assert.equal(cleanStack(`Error: x\n    at ${process.cwd()}/dist/a.js:1`), "Error: x\n    at ./dist/a.js:1");
});

test("a recorder with redact on never writes the secret", () => {
  const f = join(mkdtempSync(join(tmpdir(), "bbx-")), "r.bbx");
  const r = new Recorder(f, { agent: "t", redact: [...DR, PATH_RULE] });
  r.prompt("key sk-abcdefghijklmnopqrstuvwxyz123456 in /home/ana/x");
  r.close();
  const t = rf(f, "utf8");
  assert.ok(!t.includes("sk-abcdef") && !t.includes("/home/ana"));
  assert.ok(t.includes("[REDACTED:openai-key]"));
});
