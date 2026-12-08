import { diagnose } from "./diagnose.js";
import { stats } from "./diff.js";
import type { Ev } from "./diff.js";

export interface SessionSummary {
  file: string;
  events: number;
  errors: number;
  toolCalls: number;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  durationMs?: number;
  findings: string[];
}

export interface Report {
  sessions: SessionSummary[];
  totals: { sessions: number; events: number; errors: number; toolCalls: number; costUsd: number; tokensIn: number; tokensOut: number; sessionsWithFindings: number };
  tools: { name: string; calls: number }[];
  findings: { code: string; sessions: number }[];
  costliest: { file: string; costUsd: number }[];
}

export function buildReport(files: { file: string; events: Ev[] }[]): Report {
  const sessions: SessionSummary[] = [];
  const toolCount = new Map<string, number>();
  const findCount = new Map<string, number>();
  for (const { file, events } of files) {
    const s = stats(events);
    const found = diagnose(events);
    for (const e of events) if (e.type === "tool_call") toolCount.set(String(e.name), (toolCount.get(String(e.name)) ?? 0) + 1);
    const codes = [...new Set(found.map((f) => f.code))];
    for (const c of codes) findCount.set(c, (findCount.get(c) ?? 0) + 1);
    sessions.push({ file, events: s.events, errors: s.errors, toolCalls: s.toolCalls, costUsd: s.costUsd, tokensIn: s.tokensIn, tokensOut: s.tokensOut, durationMs: s.durationMs, findings: codes });
  }
  const sum = (f: (s: SessionSummary) => number) => sessions.reduce((a, s) => a + f(s), 0);
  return {
    sessions,
    totals: { sessions: sessions.length, events: sum((s) => s.events), errors: sum((s) => s.errors), toolCalls: sum((s) => s.toolCalls), costUsd: sum((s) => s.costUsd), tokensIn: sum((s) => s.tokensIn), tokensOut: sum((s) => s.tokensOut), sessionsWithFindings: sessions.filter((s) => s.findings.length).length },
    tools: [...toolCount].map(([name, calls]) => ({ name, calls })).sort((a, b) => b.calls - a.calls || (a.name < b.name ? -1 : 1)).slice(0, 10),
    findings: [...findCount].map(([code, n]) => ({ code, sessions: n })).sort((a, b) => b.sessions - a.sessions || (a.code < b.code ? -1 : 1)),
    costliest: [...sessions].sort((a, b) => b.costUsd - a.costUsd).slice(0, 5).filter((s) => s.costUsd > 0).map((s) => ({ file: s.file, costUsd: s.costUsd })),
  };
}

export function formatReport(r: Report): string {
  const t = r.totals;
  const lines = [
    `${t.sessions} sessions, ${t.events} events, ${t.toolCalls} tool calls, ${t.errors} errors`,
    `tokens ${t.tokensIn} in / ${t.tokensOut} out, cost $${t.costUsd.toFixed(4)}`,
    `${t.sessionsWithFindings} of ${t.sessions} sessions have problems found by \`diagnose\``,
  ];
  if (r.findings.length) lines.push("", "Problems (sessions affected):", ...r.findings.map((f) => `  ${f.code.padEnd(18)} ${f.sessions}`));
  if (r.tools.length) lines.push("", "Most used tools:", ...r.tools.map((x) => `  ${x.name.padEnd(28)} ${x.calls}`));
  if (r.costliest.length) lines.push("", "Costliest sessions:", ...r.costliest.map((x) => `  $${x.costUsd.toFixed(4)}  ${x.file}`));
  return lines.join("\n");
}
