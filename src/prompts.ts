import { createHash } from "node:crypto";
import { diagnose } from "./diagnose.js";
import { stats } from "./diff.js";
import type { Ev } from "./diff.js";

export type SortKey = "problems" | "errors" | "findings" | "cost" | "tokens" | "duration";
export const SORT_KEYS: SortKey[] = ["problems", "errors", "findings", "cost", "tokens", "duration"];

export interface RunSummary {
  file: string;
  errors: number;
  findings: number;
  costUsd: number;
  tokens: number;
  durationMs: number | undefined;
}

export interface PromptGroup {
  id: string;
  text: string | null;
  runs: number;
  files: string[];
  /** runs with at least one error or diagnose finding */
  badRuns: number;
  errorsPerRun: number;
  findingsPerRun: number;
  avgCostUsd: number;
  avgTokens: number;
  avgDurationMs: number | undefined;
}

/** All system prompts of a session in order, normalised (trimmed, whitespace collapsed). Null if none was recorded. */
export function systemPromptOf(events: Ev[]): string | null {
  const parts = events
    .filter((e) => e.type === "prompt" && e.role === "system" && typeof e.text === "string")
    .map((e) => (e.text as string).replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return parts.length ? parts.join("\n---\n") : null;
}

export function promptId(text: string | null): string {
  return text === null ? "none" : createHash("sha256").update(text).digest("hex").slice(0, 8);
}

export function summarizeRun(file: string, events: Ev[]): RunSummary {
  const s = stats(events);
  return { file, errors: s.errors, findings: diagnose(events).length, costUsd: s.costUsd, tokens: s.tokensIn + s.tokensOut, durationMs: s.durationMs };
}

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Group runs by identical system prompt text and compute per-run averages. No model is involved. */
export function groupRuns(runs: { file: string; events: Ev[] }[]): PromptGroup[] {
  const by = new Map<string, { text: string | null; runs: RunSummary[] }>();
  for (const r of runs) {
    const text = systemPromptOf(r.events);
    const id = promptId(text);
    const g = by.get(id) ?? { text, runs: [] };
    g.runs.push(summarizeRun(r.file, r.events));
    by.set(id, g);
  }
  return [...by.entries()].map(([id, g]) => {
    const ds = g.runs.map((r) => r.durationMs).filter((d): d is number => d !== undefined);
    return {
      id,
      text: g.text,
      runs: g.runs.length,
      files: g.runs.map((r) => r.file),
      badRuns: g.runs.filter((r) => r.errors + r.findings > 0).length,
      errorsPerRun: avg(g.runs.map((r) => r.errors)),
      findingsPerRun: avg(g.runs.map((r) => r.findings)),
      avgCostUsd: avg(g.runs.map((r) => r.costUsd)),
      avgTokens: avg(g.runs.map((r) => r.tokens)),
      avgDurationMs: ds.length ? avg(ds) : undefined,
    };
  });
}

function key(g: PromptGroup, k: SortKey): number {
  switch (k) {
    case "errors": return g.errorsPerRun;
    case "findings": return g.findingsPerRun;
    case "cost": return g.avgCostUsd;
    case "tokens": return g.avgTokens;
    case "duration": return g.avgDurationMs ?? Infinity;
    default: return g.badRuns / g.runs;
  }
}

/** Best first (lowest value). Ties: more runs first, then id, so the order never changes between calls. */
export function rank(groups: PromptGroup[], k: SortKey = "problems"): PromptGroup[] {
  return [...groups].sort((a, b) => key(a, k) - key(b, k) || b.runs - a.runs || (a.id < b.id ? -1 : 1));
}

export const FEW_RUNS = 5;

const L = {
  en: { id: "prompt", runs: "runs", bad: "runs with a problem", err: "errors/run", fnd: "findings/run", cost: "avg cost $", tok: "avg tokens", dur: "avg secs", none: "(no system prompt recorded)", few: "few runs, treat as noise", note: `Descriptive only. Groups with fewer than ${FEW_RUNS} runs say little. Different prompts usually see different tasks.` },
  ar: { id: "التعليمات", runs: "التشغيلات", bad: "تشغيلات بها مشكلة", err: "أخطاء/تشغيل", fnd: "ملاحظات/تشغيل", cost: "متوسط التكلفة $", tok: "متوسط الرموز", dur: "متوسط الثواني", none: "(لم تُسجَّل تعليمات النظام)", few: "عدد قليل من التشغيلات، لا تعتمد عليه", note: `وصف فقط. المجموعات التي فيها أقل من ${FEW_RUNS} تشغيلات لا تدل على شيء. التعليمات المختلفة غالبًا تواجه مهام مختلفة.` },
};

export function formatRanking(groups: PromptGroup[], lang: "en" | "ar" = "en"): string {
  const t = L[lang];
  const out: string[] = [];
  groups.forEach((g, i) => {
    const preview = g.text === null ? t.none : g.text.length > 70 ? g.text.slice(0, 70) + "…" : g.text;
    out.push(`${i + 1}. [${g.id}] ${preview}`);
    const dur = g.avgDurationMs === undefined ? "-" : (g.avgDurationMs / 1000).toFixed(1);
    out.push(`   ${t.runs}: ${g.runs}   ${t.bad}: ${g.badRuns}/${g.runs}   ${t.err}: ${g.errorsPerRun.toFixed(2)}   ${t.fnd}: ${g.findingsPerRun.toFixed(2)}`);
    out.push(`   ${t.cost}: ${g.avgCostUsd.toFixed(4)}   ${t.tok}: ${Math.round(g.avgTokens)}   ${t.dur}: ${dur}${g.runs < FEW_RUNS ? `   ** ${t.few}` : ""}`);
  });
  out.push("", t.note);
  return out.join("\n");
}
