export type Ev = { seq: number; t: string; type: string; [k: string]: any };

export interface Stats {
  events: number;
  responses: number;
  toolCalls: number;
  errors: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  durationMs: number | undefined;
}

export interface DiffLine {
  op: "=" | "-" | "+";
  ev: Ev;
}

export interface DiffResult {
  a: Stats;
  b: Stats;
  lines: DiffLine[];
  identical: boolean;
}

/** What makes two events "the same step". Timestamps, seq and durations are ignored. */
export function signature(e: Ev): string {
  switch (e.type) {
    case "prompt":
      return `prompt|${e.text}`;
    case "response":
      return `response|${e.text}`;
    case "tool_call":
      return `tool_call|${e.name}|${JSON.stringify(e.args)}`;
    case "tool_result":
      return `tool_result|${e.name}|${JSON.stringify(e.result)}`;
    case "error":
      return `error|${e.message}`;
    case "session_start":
      return "session_start";
    default:
      return e.type;
  }
}

export function stats(events: Ev[]): Stats {
  const s: Stats = { events: events.length, responses: 0, toolCalls: 0, errors: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, durationMs: undefined };
  for (const e of events) {
    if (e.type === "response") s.responses++;
    if (e.type === "tool_call") s.toolCalls++;
    if (e.type === "error") s.errors++;
    s.tokensIn += e.tokensIn ?? 0;
    s.tokensOut += e.tokensOut ?? 0;
    s.costUsd += e.costUsd ?? 0;
  }
  const first = Date.parse(events[0]?.t ?? "");
  const last = Date.parse(events[events.length - 1]?.t ?? "");
  if (!Number.isNaN(first) && !Number.isNaN(last)) s.durationMs = last - first;
  return s;
}

/** Longest-common-subsequence diff over event signatures. */
export function diffSessions(a: Ev[], b: Ev[]): DiffResult {
  const sa = a.map(signature);
  const sb = b.map(signature);
  const n = sa.length;
  const m = sb.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = sa[i] === sb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (sa[i] === sb[j]) {
      lines.push({ op: "=", ev: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ op: "-", ev: a[i++] });
    } else {
      lines.push({ op: "+", ev: b[j++] });
    }
  }
  while (i < n) lines.push({ op: "-", ev: a[i++] });
  while (j < m) lines.push({ op: "+", ev: b[j++] });
  return { a: stats(a), b: stats(b), lines, identical: lines.every((l) => l.op === "=") };
}
