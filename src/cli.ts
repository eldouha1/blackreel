#!/usr/bin/env node
import { readFileSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { validateFile } from "./validate.js";
import { createProxy } from "./proxy.js";
import { diffSessions, signature, wordDiff } from "./diff.js";
import { guardOverwrite } from "./safe.js";
import { runTest } from "./retest.js";
import { exportHtml } from "./export.js";
import { forkSession } from "./fork.js";
import { diagnose, describe } from "./diagnose.js";
import { shrink } from "./shrink.js";
import { checkRules, validateRules } from "./assert.js";
import { buildPlan, createMock } from "./mock.js";
import { Watcher, liveRules } from "./watch.js";
import { groupRuns, rank, formatRanking, SORT_KEYS } from "./prompts.js";
import { buildReport, formatReport } from "./report.js";
import { signFile, verifyChain } from "./sign.js";
import { readdirSync } from "node:fs";
import { writeFileSync } from "node:fs";
import { DEFAULT_PRICES, loadPrices } from "./pricing.js";
import { DEFAULT_RULES, EMAIL_RULE, PATH_RULE, loadRules, redactFile } from "./redact.js";

type Ev = { seq: number; t: string; type: string; [k: string]: any };

const USE_COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const COLORS: Record<string, string> = {
  prompt: "36", // cyan
  response: "32", // green
  tool_call: "33", // yellow
  tool_result: "33",
  error: "31", // red
  session_start: "90",
  session_end: "90",
};

function paint(type: string, s: string): string {
  const c = COLORS[type];
  return USE_COLOR && c ? `\x1b[${c}m${s}\x1b[0m` : s;
}

function load(path: string): Ev[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

interface ReplayOpts {
  only?: Set<string>;
  max: number; // max characters of a payload, 0 = no limit
  follow: boolean;
}

function clip(s: string, max: number): string {
  if (max > 0 && s.length > max) return s.slice(0, max) + ` ... (+${s.length - max} chars, use --full)`;
  return s;
}

export function formatEvent(e: Ev, max: number): string {
  const time = e.t.slice(11, 19);
  const j = (v: unknown) => clip(JSON.stringify(v), max);
  let body: string;
  switch (e.type) {
    case "prompt": body = `${e.role === "system" ? "SYSTEM    " : "USER      "}${clip(String(e.text), max)}`; break;
    case "response": {
      const extra = e.costUsd !== undefined ? `  [$${e.costUsd}]` : "";
      body = `AGENT     ${clip(String(e.text), max)}${extra}`;
      break;
    }
    case "tool_call": body = `TOOL ->  ${e.name} ${j(e.args)}`; break;
    case "tool_result": {
      const ms = e.durationMs !== undefined ? `  (${e.durationMs} ms)` : "";
      body = `TOOL <-  ${e.name} ${j(e.result)}${ms}`;
      break;
    }
    case "error": body = `ERROR     ${e.message}`; break;
    case "tools": body = `TOOLS     ${(e.defs ?? []).length} definition(s): ${(e.defs ?? []).map((d: any) => d?.function?.name ?? d?.name ?? "?").join(", ")}`; break;
    default: body = e.type;
  }
  return paint(e.type, `${time} ${body}`);
}

function parseReplayArgs(args: string[]): { file?: string; opts: ReplayOpts } {
  const opts: ReplayOpts = { max: 200, follow: false };
  let file: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--only") opts.only = new Set((args[++i] ?? "").split(",").filter(Boolean));
    else if (a === "--full") opts.max = 0;
    else if (a === "--max") opts.max = Number(args[++i]) || 200;
    else if (a === "--follow" || a === "-f") opts.follow = true;
    else if (!a.startsWith("-")) file = a;
  }
  return { file, opts };
}

function replay(path: string, opts: ReplayOpts) {
  const show = (e: Ev) => {
    if (opts.only && !opts.only.has(e.type)) return;
    console.log(formatEvent(e, opts.max));
  };
  for (const e of load(path)) show(e);
  if (!opts.follow) return;

  // --follow: print new lines as they are appended, until Ctrl+C
  let pos = statSync(path).size;
  let partial = "";
  setInterval(() => {
    const size = statSync(path).size;
    if (size <= pos) return;
    const buf = Buffer.alloc(size - pos);
    const fd = openSync(path, "r");
    readSync(fd, buf, 0, buf.length, pos);
    closeSync(fd);
    pos = size;
    const lines = (partial + buf.toString("utf8")).split("\n");
    partial = lines.pop() ?? "";
    for (const line of lines.filter(Boolean)) show(JSON.parse(line));
  }, 300);
}

function summary(path: string) {
  const events = load(path);
  const counts: Record<string, number> = {};
  let cost = 0;
  for (const e of events) {
    counts[e.type] = (counts[e.type] ?? 0) + 1;
    cost += e.costUsd ?? 0;
  }
  console.log("events:", events.length);
  console.log(counts);
  console.log("total cost (USD):", cost.toFixed(4));
  console.log("errors:", counts["error"] ?? 0);
}

function diff(a: string, b: string): number {
  const r = diffSessions(load(a), load(b));
  const row = (label: string, x: number | string, y: number | string) => {
    const mark = String(x) === String(y) ? " " : "*";
    console.log(`${mark} ${label.padEnd(14)} ${String(x).padStart(10)} ${String(y).padStart(10)}`);
  };
  console.log(`  ${"".padEnd(14)} ${"A".padStart(10)} ${"B".padStart(10)}`);
  row("events", r.a.events, r.b.events);
  row("responses", r.a.responses, r.b.responses);
  row("tool calls", r.a.toolCalls, r.b.toolCalls);
  row("errors", r.a.errors, r.b.errors);
  row("tokens in", r.a.tokensIn, r.b.tokensIn);
  row("tokens out", r.a.tokensOut, r.b.tokensOut);
  row("cost (USD)", r.a.costUsd.toFixed(4), r.b.costUsd.toFixed(4));
  if (r.a.durationMs !== undefined && r.b.durationMs !== undefined) {
    row("duration (s)", (r.a.durationMs / 1000).toFixed(1), (r.b.durationMs / 1000).toFixed(1));
  }
  console.log("");
  if (r.identical) {
    console.log("Same steps in both sessions (timestamps and durations ignored).");
    return 0;
  }
  const short = (e: Ev) => {
    const sig = signature(e).replace(/\n/g, " ");
    return sig.length > 110 ? sig.slice(0, 107) + "..." : sig;
  };
  // Collapse runs of unchanged steps so the differences stand out.
  let run: typeof r.lines = [];
  const flush = () => {
    if (run.length > 2) {
      console.log(`  ... ${run.length} unchanged steps`);
    } else {
      for (const l of run) console.log(`  ${short(l.ev)}`);
    }
    run = [];
  };
  let prevMinus: Ev | undefined;
  for (const l of r.lines) {
    if (l.op === "=") {
      run.push(l);
      prevMinus = undefined;
      continue;
    }
    flush();
    const text = `${l.op} ${short(l.ev)}`;
    console.log(USE_COLOR ? `\x1b[${l.op === "-" ? "31" : "32"}m${text}\x1b[0m` : text);
    if (l.op === "+" && prevMinus && prevMinus.type === l.ev.type && ["prompt", "response", "error"].includes(l.ev.type)) {
      const field = l.ev.type === "error" ? "message" : "text";
      const wd = wordDiff(String(prevMinus[field] ?? ""), String(l.ev[field] ?? ""));
      if (wd) console.log(`  ~ ${wd.length > 400 ? wd.slice(0, 397) + "..." : wd}`);
    }
    prevMinus = l.op === "-" ? l.ev : undefined;
  }
  flush();
  console.log("\n- only in A, + only in B, ~ word changes ([-removed-] {+added+})");
  return 1;
}

async function testCmd(args: string[]): Promise<number> {
  const file = args[0];
  let target = "";
  const o: any = { replace: [] as [string, string][] };
  let keyEnv = "OPENAI_API_KEY";
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--target") target = args[++i] ?? "";
    else if (a === "--model") o.model = args[++i];
    else if (a === "--path") o.path = args[++i];
    else if (a === "--out") o.out = args[++i];
    else if (a === "--similar") o.similar = Number(args[++i]);
    else if (a === "--force") o.force = true;
    else if (a === "--temperature") o.temperature = Number(args[++i]);
    else if (a === "--api-key-env") keyEnv = args[++i] ?? keyEnv;
    else if (a === "--system-file") o.system = readFileSync(args[++i] ?? "", "utf8").trim();
    else if (a === "--replace") {
      const [from, ...to] = (args[++i] ?? "").split("=>");
      if (!from || to.length === 0) { console.error('--replace needs "from=>to"'); return 2; }
      o.replace.push([from, to.join("=>")]);
    } else { console.error(`unknown option ${a}`); return 2; }
  }
  if (!file || !target) { usage(2); return 2; }
  if (o.similar !== undefined && !(o.similar >= 0 && o.similar <= 1)) { console.error("--similar must be between 0 and 1"); return 2; }
  o.target = target;
  o.apiKey = process.env[keyEnv];
  if (!o.apiKey && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(target)) {
    console.error(`No API key found in $${keyEnv}. Set it, or pick another variable with --api-key-env.`);
    return 2;
  }
  let r;
  try {
    r = await runTest(load(file), o);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
  const clipTxt = (s: string) => (s.length > 160 ? s.slice(0, 157) + "..." : s).replace(/\n/g, " ");
  for (const s of r.steps) {
    const label = s.status.toUpperCase().padEnd(8);
    const line = `${label} step @${s.seq}${s.reason ? `  (${s.reason})` : ""}`;
    console.log(USE_COLOR && s.status !== "same" && s.status !== "skipped" ? `\x1b[31m${line}\x1b[0m` : line);
    if (s.status === "changed") {
      console.log(`  - ${clipTxt(s.recorded ?? "")}`);
      console.log(`  + ${clipTxt(s.actual ?? "")}`);
      console.log(`  similarity ${(s.similarity ?? 0).toFixed(2)}`);
    }
  }
  console.log(`\n${r.same} same, ${r.changed} changed, ${r.skipped} skipped, ${r.errors} errors`);
  if (o.out) console.log(`New run written to ${o.out}. Compare with: blackreel diff ${file} ${o.out}`);
  return r.changed > 0 || r.errors > 0 ? 1 : 0;
}

function exportCmd(args: string[]): number {
  const file = args[0];
  let html = false;
  let force = false;
  let out = "";
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--html") html = true;
    else if (args[i] === "--force") force = true;
    else if (args[i] === "--out") out = args[++i] ?? "";
    else { console.error(`unknown option ${args[i]}`); return 2; }
  }
  if (!file || !html) { console.error("usage: blackreel export <file.bbx> --html [--out file.html]"); return 2; }
  const problems = validateFile(file);
  if (problems.length) { console.error(`Not a valid .bbx file:\n  ${problems.slice(0, 5).join("\n  ")}`); return 1; }
  const dest = out || file.replace(/\.bbx$/, "") + ".html";
  try { guardOverwrite(dest, force); } catch (err) { console.error((err as Error).message); return 1; }
  writeFileSync(dest, exportHtml(load(file), file.split("/").pop() ?? file));
  console.log(`Wrote ${dest} (one file, no network needed). Open it in a browser.`);
  return 0;
}

async function forkCmd(args: string[]): Promise<number> {
  const file = args[0];
  let at = NaN;
  let edit: string | undefined;
  let out = "";
  let run = false;
  let force = false;
  let target = "";
  let model: string | undefined;
  let keyEnv = "OPENAI_API_KEY";
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--at") at = Number(args[++i]);
    else if (a === "--edit") edit = args[++i] ?? "";
    else if (a === "--out") out = args[++i] ?? "";
    else if (a === "--run") run = true;
    else if (a === "--force") force = true;
    else if (a === "--target") target = args[++i] ?? "";
    else if (a === "--model") model = args[++i];
    else if (a === "--api-key-env") keyEnv = args[++i] ?? keyEnv;
    else { console.error(`unknown option ${a}`); return 2; }
  }
  if (!file || Number.isNaN(at)) { console.error('usage: blackreel fork <file.bbx> --at <seq> [--edit "new user message"] [--out fork.bbx] [--run --target <url> [--model M]]'); return 2; }
  if (run && !target) { console.error("--run needs --target"); return 2; }
  const apiKey = process.env[keyEnv];
  if (run && !apiKey && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(target)) { console.error(`No API key found in $${keyEnv}. Set it, or pick another variable with --api-key-env.`); return 2; }
  const dest = out || file.replace(/\.bbx$/, "") + `.fork-${at}.bbx`;
  try {
    const r = await forkSession(load(file), { at, edit, out: dest, force, run: run ? { target, model, apiKey } : undefined });
    console.log(`Forked at step ${at}: kept ${r.kept} events${r.edited ? ", added your edited message" : ""}.`);
    if (r.reply !== undefined) console.log(`New reply from ${r.model ?? "the model"}: ${r.reply.length > 300 ? r.reply.slice(0, 297) + "..." : r.reply}`);
    console.log(`Wrote ${dest}. Compare with: blackreel diff ${file} ${dest}`);
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

function diagnoseCmd(args: string[]): number {
  const file = args[0];
  let lang: "en" | "ar" = "en";
  let json = false;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--lang") { const v = args[++i]; if (v !== "en" && v !== "ar") { console.error("--lang must be en or ar"); return 2; } lang = v; }
    else if (args[i] === "--json") json = true;
    else { console.error(`unknown option ${args[i]}`); return 2; }
  }
  if (!file) { console.error("usage: blackreel diagnose <file.bbx> [--lang ar] [--json]"); return 2; }
  const events = load(file);
  const findings = diagnose(events);
  if (json) { console.log(JSON.stringify(findings, null, 2)); return findings.length ? 1 : 0; }
  if (findings.length === 0) { console.log(lang === "ar" ? "لم تُكتشف أي مشكلة بالفحوص الثابتة." : "No problems found by the built-in checks."); return 0; }
  for (const f of findings) console.log(describe(f, lang));
  return 1;
}

function shrinkCmd(args: string[]): number {
  const file = args[0];
  let out = "";
  let force = false;
  const p: any = {};
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--error") { try { p.errorMatches = new RegExp(args[++i] ?? "", "i"); } catch { console.error("--error needs a valid regular expression"); return 2; } }
    else if (a === "--finding") p.finding = args[++i];
    else if (a === "--out") out = args[++i] ?? "";
    else if (a === "--force") force = true;
    else { console.error(`unknown option ${a}`); return 2; }
  }
  if (!file || (!p.errorMatches && !p.finding)) { console.error('usage: blackreel shrink <file.bbx> (--error <regex> | --finding <loop|rate_limit|context_overflow|unknown_tool|bad_tool_args|cost_spike|error>) [--out small.bbx] [--force]'); return 2; }
  const dest = out || file.replace(/\.bbx$/, "") + ".small.bbx";
  try {
    guardOverwrite(dest, force);
    const events = load(file);
    const small = shrink(events, p);
    writeFileSync(dest, small.map((e) => JSON.stringify(e)).join("\n") + "\n");
    console.log(`Shrunk ${events.length} events to ${small.length}. Wrote ${dest}.`);
    console.log("The predicate was checked on the recorded events only; the agent and model were not re-run.");
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

function reportCmd(args: string[]): number {
  const json = args.includes("--json");
  const paths = args.filter((a) => a !== "--json");
  if (paths.length === 0) { console.error("usage: blackreel report <file.bbx|dir>... [--json]"); return 2; }
  const files: string[] = [];
  for (const p of paths) {
    if (statSync(p).isDirectory()) for (const f of readdirSync(p).sort()) { if (f.endsWith(".bbx")) files.push(p.replace(/\/$/, "") + "/" + f); }
    else files.push(p);
  }
  if (files.length === 0) { console.error("no .bbx files found"); return 1; }
  const loaded: { file: string; events: Ev[] }[] = [];
  for (const f of files) {
    try { loaded.push({ file: f, events: load(f) }); } catch (err) { console.error(`skipped ${f}: ${err instanceof Error ? err.message : String(err)}`); }
  }
  const r = buildReport(loaded);
  console.log(json ? JSON.stringify(r, null, 2) : formatReport(r));
  return 0;
}

function signCmd(args: string[], verify: boolean): number {
  const file = args[0];
  let keyEnv = "";
  let force = false;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--key-env") keyEnv = args[++i] ?? "";
    else if (args[i] === "--force") force = true;
    else { console.error(`unknown option ${args[i]}`); return 2; }
  }
  if (!file) { console.error(`usage: blackreel ${verify ? "verify" : "sign"} <file.bbx> [--key-env NAME]${verify ? "" : " [--force]"}`); return 2; }
  const key = keyEnv ? process.env[keyEnv] : undefined;
  if (keyEnv && !key) { console.error(`$${keyEnv} is not set`); return 2; }
  const sidecar = file + ".chain.json";
  try {
    if (verify) {
      const expected = JSON.parse(readFileSync(sidecar, "utf8"));
      const r = verifyChain(file, expected, key);
      console.log(r.ok ? `OK: ${file} matches ${sidecar} (${expected.algo}, ${expected.lines} lines)` : `FAILED: ${r.reason}`);
      return r.ok ? 0 : 1;
    }
    guardOverwrite(sidecar, force);
    const c = signFile(file, key);
    writeFileSync(sidecar, JSON.stringify(c, null, 2) + "\n");
    console.log(`Wrote ${sidecar} (${c.algo}, ${c.lines} lines).`);
    if (!key) console.log("No key was used: this detects accidental or careless edits, but anyone can edit the file and recompute the chain. Use --key-env to make that require a secret key.");
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

function assertCmd(args: string[]): number {
  const ri = args.indexOf("--rules");
  const pos = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--rules");
  const rf = ri >= 0 ? args[ri + 1] : pos[pos.length - 1];
  const files = ri >= 0 ? pos : pos.slice(0, -1);
  if (files.length === 0 || !rf) { console.error("usage: blackreel assert <file.bbx>... <rules.json>   (or --rules rules.json)"); return 2; }
  let rules: unknown;
  try { rules = JSON.parse(readFileSync(rf, "utf8")); } catch (err) { console.error(`cannot read ${rf}: ${err instanceof Error ? err.message : String(err)}`); return 2; }
  const bad = validateRules(rules);
  if (bad.length) { console.error(bad.join("\n")); return 2; }
  let failed = 0;
  for (const f of files) {
    console.log(f);
    for (const r of checkRules(load(f), rules as any)) {
      if (!r.ok) failed++;
      console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.rule}  (${r.detail})`);
    }
  }
  console.log(failed ? `\n${failed} rule(s) failed` : "\nall rules passed");
  return failed ? 1 : 0;
}

function mockCmd(args: string[]): number {
  const file = args[0];
  let port = 8788;
  let loop = false;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--port") port = Number(args[++i]);
    else if (args[i] === "--loop") loop = true;
    else { console.error(`unknown option ${args[i]}`); return 2; }
  }
  if (!file) { console.error("usage: blackreel mock <file.bbx> [--port 8788] [--loop]"); return 2; }
  const plan = buildPlan(load(file));
  if (plan.steps.length === 0) { console.error("that recording has no model replies to serve"); return 1; }
  const server = createMock({ plan, onExhausted: loop ? "loop" : "error" });
  server.listen(port, "127.0.0.1", () => {
    console.log(`blackreel mock on http://127.0.0.1:${port} serving ${plan.steps.length} recorded replies and ${plan.results.length} tool results from ${file}`);
    console.log("Point your agent's base URL here. Replies come back in recorded order and ignore what the request says. Tool results: POST /__blackreel/tool {name,args}.");
  });
  return 0;
}

function watchCmd(args: string[]): number {
  const file = args[0];
  let rulesFile: string | undefined;
  let lang: "en" | "ar" = "en";
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--rules") rulesFile = args[++i];
    else if (args[i] === "--lang") { const v = args[++i]; if (v !== "en" && v !== "ar") { console.error("--lang must be en or ar"); return 2; } lang = v; }
    else { console.error(`unknown option ${args[i]}`); return 2; }
  }
  if (!file) { console.error("usage: blackreel watch <file.bbx> [--rules rules.json] [--lang ar]"); return 2; }
  let rules: any[] = [];
  if (rulesFile) {
    try { rules = JSON.parse(readFileSync(rulesFile, "utf8")); } catch (err) { console.error(`cannot read ${rulesFile}: ${err instanceof Error ? err.message : String(err)}`); return 2; }
    const bad = validateRules(rules);
    if (bad.length) { console.error(bad.join("\n")); return 2; }
  }
  const { live, skipped } = liveRules(rules);
  if (skipped.length) console.log(`note: not checked live (they need the finished session): ${skipped.join(", ")}`);
  const w = new Watcher(live, lang);
  const show = (batch: Ev[]) => {
    for (const e of batch) console.log(formatEvent(e, 200));
    for (const a of w.push(batch)) console.log(a);
  };
  show(load(file));
  let pos = statSync(file).size;
  let partial = "";
  console.log(`watching ${file} (Ctrl+C to stop)`);
  process.on("SIGINT", () => { console.log(w.violations ? `\n${w.violations} rule(s) broken` : "\nno rules broken"); process.exit(w.violations ? 1 : 0); });
  setInterval(() => {
    const size = statSync(file).size;
    if (size <= pos) return;
    const buf = Buffer.alloc(size - pos);
    const fd = openSync(file, "r");
    readSync(fd, buf, 0, buf.length, pos);
    closeSync(fd);
    pos = size;
    const lines = (partial + buf.toString("utf8")).split("\n");
    partial = lines.pop() ?? "";
    const batch: Ev[] = [];
    for (const line of lines.filter(Boolean)) { try { batch.push(JSON.parse(line)); } catch { /* skip a bad line */ } }
    show(batch);
  }, 300);
  return 0;
}

function promptsCmd(args: string[]): number {
  const files: string[] = [];
  let lang: "en" | "ar" = "en";
  let json = false;
  let sort: (typeof SORT_KEYS)[number] = "problems";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--lang") { const v = args[++i]; if (v !== "en" && v !== "ar") { console.error("--lang must be en or ar"); return 2; } lang = v; }
    else if (a === "--json") json = true;
    else if (a === "--sort") { const v = args[++i] as any; if (!SORT_KEYS.includes(v)) { console.error(`--sort must be one of ${SORT_KEYS.join(", ")}`); return 2; } sort = v; }
    else if (a.startsWith("--")) { console.error(`unknown option ${a}`); return 2; }
    else files.push(a);
  }
  if (files.length === 0) { console.error("usage: blackreel prompts <file.bbx>... [--sort problems|errors|findings|cost|tokens|duration] [--lang ar] [--json]"); return 2; }
  const runs: { file: string; events: Ev[] }[] = [];
  for (const f of files) {
    try { runs.push({ file: f, events: load(f) }); } catch (err) { console.error(`cannot read ${f}: ${err instanceof Error ? err.message : String(err)}`); return 2; }
  }
  const groups = rank(groupRuns(runs), sort);
  if (json) { console.log(JSON.stringify(groups, null, 2)); return 0; }
  console.log(`${runs.length} run(s), ${groups.length} system prompt version(s), sorted by ${sort} (best first)\n`);
  console.log(formatRanking(groups, lang));
  return 0;
}

function validate(path: string) {
  const problems = validateFile(path);
  if (problems.length === 0) {
    console.log("OK: valid .bbx file");
    return;
  }
  for (const p of problems) console.error(p);
  console.error(`${problems.length} problem(s) found`);
  process.exit(2);
}

function redact(args: string[]) {
  const files: string[] = [];
  const rules = [...DEFAULT_RULES];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--emails") rules.push(EMAIL_RULE);
    else if (args[i] === "--paths") rules.push(PATH_RULE);
    else if (args[i] === "--rules") rules.push(...loadRules(args[++i] ?? ""));
    else files.push(args[i]);
  }
  const [input, output] = files;
  if (!input || !output) return usage();
  try { guardOverwrite(output, args.includes("--force")); } catch (err) { console.error((err as Error).message); process.exit(1); }
  const res = redactFile(input, output, rules);
  console.log(`Wrote ${output}: ${res.count} value(s) redacted`);
  for (const [name, n] of Object.entries(res.byRule)) console.log(`  ${name}: ${n}`);
  console.log("Review the output before sharing. Redaction is pattern-based and can miss secrets.");
}

function proxy(args: string[]) {
  let port = 8787;
  let out = "session.bbx";
  let target = "";
  let pricesFile = "";
  let budget: number | undefined;
  let force = false;
  let redactOn = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--redact") redactOn = true;
    else if (args[i] === "--port") port = Number(args[++i]);
    else if (args[i] === "--out") out = args[++i] ?? out;
    else if (args[i] === "--target") target = args[++i] ?? "";
    else if (args[i] === "--prices") pricesFile = args[++i] ?? "";
    else if (args[i] === "--budget") budget = Number(args[++i]);
    else if (args[i] === "--force") force = true;
  }
  if (!target) return usage();
  if (budget !== undefined && !(budget > 0)) { console.error("--budget needs a positive number of US dollars"); process.exit(2); }
  let server;
  try {
    server = createProxy({ target, out, force, redact: redactOn ? [...DEFAULT_RULES, PATH_RULE] : undefined, budgetUsd: budget, prices: pricesFile ? { ...DEFAULT_PRICES, ...loadPrices(pricesFile) } : undefined });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
  server.listen(port, "127.0.0.1", () => {
    console.log(`Recording to ${out}`);
    console.log(`Point your app's base URL at http://127.0.0.1:${port} (forwarding to ${target}). Ctrl+C to stop.`);
  });
  process.on("SIGINT", () => server.close(() => process.exit(0)));
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "--version" || cmd === "-v" || cmd === "version") {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  console.log(pkg.version);
} else if (cmd === "--help" || cmd === "-h" || cmd === "help") {
  usage(0);
} else if (cmd === "replay") {
  const { file, opts } = parseReplayArgs(rest);
  if (!file) usage();
  else replay(file, opts);
} else if (cmd === "summary" && rest[0]) summary(rest[0]);
else if (cmd === "validate" && rest[0]) validate(rest[0]);
else if (cmd === "diagnose") process.exitCode = diagnoseCmd(rest);
else if (cmd === "shrink") process.exitCode = shrinkCmd(rest);
else if (cmd === "report") process.exitCode = reportCmd(rest);
else if (cmd === "sign") process.exitCode = signCmd(rest, false);
else if (cmd === "verify") process.exitCode = signCmd(rest, true);
else if (cmd === "assert") process.exitCode = assertCmd(rest);
else if (cmd === "mock") process.exitCode = mockCmd(rest);
else if (cmd === "fork") forkCmd(rest).then((code) => { process.exitCode = code; });
else if (cmd === "export") process.exitCode = exportCmd(rest);
else if (cmd === "test") testCmd(rest).then((code) => { process.exitCode = code; });
else if (cmd === "diff" && rest[0] && rest[1]) process.exitCode = diff(rest[0], rest[1]);
else if (cmd === "redact") redact(rest);
else if (cmd === "proxy") proxy(rest);
else if (cmd === "prompts") process.exitCode = promptsCmd(rest);
else if (cmd === "watch") { const c = watchCmd(rest); if (c) process.exitCode = c; }
else usage();

function usage(code = 1) {
  console.log(`blackreel: record, replay and compare AI agent sessions (.bbx files)

usage:
  blackreel replay <file.bbx> [--only prompt,tool_call,error] [--max N | --full] [--follow]
  blackreel summary <file.bbx>
  blackreel validate <file.bbx>
  blackreel diff <a.bbx> <b.bbx>
  blackreel diagnose <file.bbx> [--lang ar] [--json]
  blackreel shrink <file.bbx> (--error <regex> | --finding <code>) [--out small.bbx]
  blackreel report <file.bbx|dir>... [--json]
  blackreel sign|verify <file.bbx> [--key-env NAME]
  blackreel assert <file.bbx>... <rules.json>
  blackreel prompts <file.bbx>... [--sort problems|errors|findings|cost|tokens|duration] [--lang ar] [--json]
  blackreel watch <file.bbx> [--rules rules.json] [--lang ar]
  blackreel mock <file.bbx> [--port 8788] [--loop]
  blackreel fork <file.bbx> --at <seq> [--edit "new message"] [--run --target <url>] [--out fork.bbx]
  blackreel export <file.bbx> --html [--out file.html]
  blackreel test <file.bbx> --target <https://api.openai.com> [--model M] [--system-file F] [--replace "a=>b"] [--similar 0.8] [--out new.bbx]
  blackreel proxy --target <https://api.openai.com> [--port 8787] [--out session.bbx] [--prices prices.json] [--budget 5] [--redact] [--force]
  blackreel redact <in.bbx> <out.bbx> [--emails] [--paths] [--rules rules.json]
  An existing output file is never overwritten unless you pass --force.
  blackreel --version

Docs: https://github.com/eldouha1/blackreel`);
  process.exit(code);
}
