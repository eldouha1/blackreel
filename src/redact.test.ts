import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Recorder } from "./recorder.js";
import { validateFile } from "./validate.js";
import { DEFAULT_RULES, EMAIL_RULE, redactFile, loadRules } from "./redact.js";

const dir = () => mkdtempSync(join(tmpdir(), "bbx-"));

test("redacts common secrets in nested values and keeps the file valid", () => {
  const d = dir();
  const src = join(d, "a.bbx");
  const out = join(d, "b.bbx");
  const r = new Recorder(src, { agent: "t" });
  r.prompt("my key is sk-abcdefghijklmnopqrstuvwxyz123456");
  r.toolCall("http", { headers: { Authorization: "Bearer abcdefghijklmnopqrstuvwxyz0123" }, token: "ghp_" + "a".repeat(36) });
  r.response("ok, AKIAABCDEFGHIJKLMNOP is an AWS key");
  r.close();
  const res = redactFile(src, out, DEFAULT_RULES);
  const text = readFileSync(out, "utf8");
  assert.equal(res.count, 4);
  assert.ok(!text.includes("sk-abc") && !text.includes("ghp_") && !text.includes("AKIA") && !text.includes("abcdefghijklmnopqrstuvwxyz0123"));
  assert.ok(text.includes("Bearer [REDACTED:bearer]"));
  assert.deepEqual(validateFile(out), []);
});

test("email rule and custom rules", () => {
  const d = dir();
  const src = join(d, "a.bbx");
  const out = join(d, "b.bbx");
  const rules = join(d, "rules.json");
  writeFileSync(rules, JSON.stringify([{ name: "cust", pattern: "cust_[0-9]+" }]));
  const r = new Recorder(src, { agent: "t" });
  r.prompt("mail bob@example.com about cust_12345");
  r.close();
  const res = redactFile(src, out, [EMAIL_RULE, ...loadRules(rules)]);
  const text = readFileSync(out, "utf8");
  assert.equal(res.count, 2);
  assert.ok(text.includes("[REDACTED:email]") && text.includes("[REDACTED:cust]"));
});

test("leaves clean files unchanged in content", () => {
  const d = dir();
  const src = join(d, "a.bbx");
  const out = join(d, "b.bbx");
  const r = new Recorder(src, { agent: "t" });
  r.prompt("hello");
  r.close();
  assert.equal(redactFile(src, out, DEFAULT_RULES).count, 0);
  assert.equal(readFileSync(out, "utf8"), readFileSync(src, "utf8"));
});
