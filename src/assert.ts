import { diagnose } from "./diagnose.js";
import { stats } from "./diff.js";
import type { Ev } from "./diff.js";

export type Rule =
  | { rule: "no_error" }
  | { rule: "max_cost_usd"; value: number }
  | { rule: "max_tokens_in"; value: number }
  | { rule: "max_tokens_out"; value: number }
  | { rule: "max_duration_s"; value: number }
  | { rule: "max_calls"; tool?: string; value: number }
  | { rule: "never_call"; tool: string }
  | { rule: "must_call"; tool: string }
  | { rule: "no_finding"; code?: string }
  | { rule: "response_matches"; regex: string }
  | { rule: "response_not_matches"; regex: string };

export interface RuleResult {
  rule: string;
  ok: boolean;
  detail: string;
}

const NAMES = ["no_error", "max_cost_usd", "max_tokens_in", "max_tokens_out", "max_duration_s", "max_calls", "never_call", "must_call", "no_finding", "response_matches", "response_not_matches"];

/** Check a rules object. Returns the problems with it, empty when it is usable. */
export function validateRules(rules: unknown): string[] {
  if (!Array.isArray(rules)) return ["the rules file must be a JSON array"];
  const bad: string[] = [];
  rules.forEach((r: any, i) => {
    if (!r || typeof r !== "object" || !NAMES.includes(r.rule)) { bad.push(`rule ${i + 1}: unknown rule ${JSON.stringify(r?.rule)} (known: ${NAMES.join(", ")})`); return; }
    if (/^max_/.test(r.rule) && typeof r.value !== "number") bad.push(`rule ${i + 1} (${r.rule}): "value" must be a number`);
    if (["never_call", "must_call"].includes(r.rule) && typeof r.tool !== "string") bad.push(`rule ${i + 1} (${r.rule}): "tool" must be a string`);
    if (/_matches$/.test(r.rule)) {
      try { new RegExp(r.regex); } catch { bad.push(`rule ${i + 1} (${r.rule}): "regex" is not a valid regular expression`); }
    }
  });
  return bad;
}

export function checkRules(events: Ev[], rules: Rule[]): RuleResult[] {
  const s = stats(events);
  const calls = events.filter((e) => e.type === "tool_call");
  const responses = events.filter((e) => e.type === "response").map((e) => String(e.text ?? ""));
  const count = (tool?: string) => calls.filter((c) => !tool || c.name === tool).length;
  return rules.map((r): RuleResult => {
    switch (r.rule) {
      case "no_error": return { rule: "no_error", ok: s.errors === 0, detail: `${s.errors} error(s)` };
      case "max_cost_usd": return { rule: `max_cost_usd ${r.value}`, ok: s.costUsd <= r.value, detail: `$${s.costUsd.toFixed(4)}` };
      case "max_tokens_in": return { rule: `max_tokens_in ${r.value}`, ok: s.tokensIn <= r.value, detail: `${s.tokensIn}` };
      case "max_tokens_out": return { rule: `max_tokens_out ${r.value}`, ok: s.tokensOut <= r.value, detail: `${s.tokensOut}` };
      case "max_duration_s": { const d = (s.durationMs ?? 0) / 1000; return { rule: `max_duration_s ${r.value}`, ok: d <= r.value, detail: `${d.toFixed(1)}s` }; }
      case "max_calls": { const n = count(r.tool); return { rule: `max_calls ${r.tool ?? "(any tool)"} ${r.value}`, ok: n <= r.value, detail: `${n} call(s)` }; }
      case "never_call": { const n = count(r.tool); return { rule: `never_call ${r.tool}`, ok: n === 0, detail: `${n} call(s)` }; }
      case "must_call": { const n = count(r.tool); return { rule: `must_call ${r.tool}`, ok: n > 0, detail: `${n} call(s)` }; }
      case "no_finding": {
        const f = diagnose(events).filter((x) => !r.code || x.code === r.code);
        return { rule: `no_finding ${r.code ?? "(any)"}`, ok: f.length === 0, detail: f.length ? `found: ${[...new Set(f.map((x) => x.code))].join(", ")}` : "none" };
      }
      case "response_matches": { const re = new RegExp(r.regex, "i"); return { rule: `response_matches /${r.regex}/`, ok: responses.some((t) => re.test(t)), detail: `${responses.length} response(s)` }; }
      case "response_not_matches": { const re = new RegExp(r.regex, "i"); return { rule: `response_not_matches /${r.regex}/`, ok: !responses.some((t) => re.test(t)), detail: `${responses.length} response(s)` }; }
    }
  });
}
