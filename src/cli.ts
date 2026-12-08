#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { validateFile } from "./validate.js";

type Ev = { seq: number; t: string; type: string; [k: string]: any };

function load(path: string): Ev[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function replay(path: string) {
  for (const e of load(path)) {
    const time = e.t.slice(11, 19);
    switch (e.type) {
      case "prompt": console.log(`${time} USER      ${e.text}`); break;
      case "response": console.log(`${time} AGENT     ${e.text}`); break;
      case "tool_call": console.log(`${time} TOOL ->  ${e.name} ${JSON.stringify(e.args)}`); break;
      case "tool_result": console.log(`${time} TOOL <-  ${e.name} ${JSON.stringify(e.result)}`); break;
      case "error": console.log(`${time} ERROR     ${e.message}`); break;
      default: console.log(`${time} ${e.type}`);
    }
  }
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

const [cmd, file] = process.argv.slice(2);
if (cmd === "replay" && file) replay(file);
else if (cmd === "summary" && file) summary(file);
else if (cmd === "validate" && file) validate(file);
else {
  console.log("usage: blackbox <replay|summary|validate> <file.bbx>");
  process.exit(1);
}
