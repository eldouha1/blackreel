import { readFileSync } from "node:fs";

const REQUIRED: Record<string, [string, string][]> = {
  session_start: [["agent", "string"]],
  prompt: [["text", "string"]],
  response: [["text", "string"]],
  tool_call: [["name", "string"]],
  tool_result: [["name", "string"]],
  tools: [["defs", "object"]],
  error: [["message", "string"]],
  session_end: [],
};

export function validateEvent(e: any, expectedSeq: number): string[] {
  const errs: string[] = [];
  if (typeof e !== "object" || e === null || Array.isArray(e)) return ["not a JSON object"];
  if (e.v !== 1) errs.push(`v must be 1, got ${JSON.stringify(e.v)}`);
  if (e.seq !== expectedSeq) errs.push(`seq must be ${expectedSeq}, got ${JSON.stringify(e.seq)}`);
  if (typeof e.t !== "string" || Number.isNaN(Date.parse(e.t))) errs.push("t must be an ISO 8601 timestamp");
  if (typeof e.type !== "string") {
    errs.push("type must be a string");
    return errs;
  }
  // Unknown event types are allowed (forward compatible).
  for (const [field, kind] of REQUIRED[e.type] ?? []) {
    if (typeof e[field] !== kind) errs.push(`${e.type}: "${field}" must be a ${kind}`);
  }
  for (const n of ["costUsd", "tokensIn", "tokensOut", "durationMs"]) {
    if (e[n] !== undefined && typeof e[n] !== "number") errs.push(`${n} must be a number`);
  }
  return errs;
}

/** Returns a list of problems with line numbers. Empty list means the file is valid. */
export function validateFile(path: string): string[] {
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
  const problems: string[] = [];
  lines.forEach((line, i) => {
    let ev: unknown;
    try {
      ev = JSON.parse(line);
    } catch {
      problems.push(`line ${i + 1}: invalid JSON`);
      return;
    }
    for (const m of validateEvent(ev, i)) problems.push(`line ${i + 1}: ${m}`);
  });
  if (lines.length === 0) problems.push("file is empty");
  return problems;
}
