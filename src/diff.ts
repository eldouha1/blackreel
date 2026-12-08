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

type Op = "=" | "-" | "+";

/** Classic table-based LCS. Fine for small inputs. */
function lcsOps(sa: string[], sb: string[]): Op[] {
  const n = sa.length;
  const m = sb.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = sa[i] === sb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (sa[i] === sb[j]) { ops.push("="); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push("-"); i++; }
    else { ops.push("+"); j++; }
  }
  while (i < n) { ops.push("-"); i++; }
  while (j < m) { ops.push("+"); j++; }
  return ops;
}

/**
 * Myers O(ND) diff. Time and memory grow with the number of differences, not the product of the
 * lengths. Returns null if there are more than maxD differences.
 */
function myersOps(a: string[], b: string[], maxD: number): Op[] | null {
  const N = a.length;
  const M = b.length;
  const max = Math.min(N + M, maxD);
  const off = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) x = v[off + k + 1];
      else x = v[off + k - 1] + 1;
      let y = x - k;
      while (x < N && y < M && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= N && y >= M) { found = d; break; }
    }
    if (found >= 0) break;
  }
  if (found < 0) return null;
  const ops: Op[] = [];
  let x = N;
  let y = M;
  for (let d = found; d > 0; d--) {
    const vv = trace[d];
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && vv[off + k - 1] < vv[off + k + 1])) prevK = k + 1;
    else prevK = k - 1;
    const prevX = vv[off + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) { ops.push("="); x--; y--; }
    if (x === prevX) { ops.push("+"); y--; } else { ops.push("-"); x--; }
  }
  while (x > 0 && y > 0) { ops.push("="); x--; y--; }
  return ops.reverse();
}

const MAX_TABLE = 4_000_000;
const MAX_EDITS = 2000;

/** Diff two lists of strings. Trims the common start and end, then picks an algorithm that scales. */
export function diffStrings(a: string[], b: string[]): Op[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const ma = a.slice(pre, a.length - suf);
  const mb = b.slice(pre, b.length - suf);
  let mid: Op[];
  if (ma.length === 0) mid = mb.map(() => "+" as Op);
  else if (mb.length === 0) mid = ma.map(() => "-" as Op);
  else if (ma.length * mb.length <= MAX_TABLE) mid = lcsOps(ma, mb);
  else {
    // Too different to align cheaply: show the whole middle as removed and added.
    mid = myersOps(ma, mb, MAX_EDITS) ?? [...ma.map(() => "-" as Op), ...mb.map(() => "+" as Op)];
  }
  return [...new Array<Op>(pre).fill("="), ...mid, ...new Array<Op>(suf).fill("=")];
}

/** Word-level diff of two texts, for showing what changed inside a message. */
export function wordDiff(a: string, b: string): string {
  const wa = a.split(/\s+/).filter(Boolean);
  const wb = b.split(/\s+/).filter(Boolean);
  if (wa.length > 600 || wb.length > 600) return "";
  const ops = diffStrings(wa, wb);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  for (const op of ops) {
    if (op === "=") { out.push(wa[i]); i++; j++; }
    else if (op === "-") { out.push(`[-${wa[i]}-]`); i++; }
    else { out.push(`{+${wb[j]}+}`); j++; }
  }
  return out.join(" ");
}

/** Diff over event signatures. */
export function diffSessions(a: Ev[], b: Ev[]): DiffResult {
  const ops = diffStrings(a.map(signature), b.map(signature));
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  for (const op of ops) {
    if (op === "=") { lines.push({ op, ev: a[i] }); i++; j++; }
    else if (op === "-") { lines.push({ op, ev: a[i++] }); }
    else { lines.push({ op, ev: b[j++] }); }
  }
  return { a: stats(a), b: stats(b), lines, identical: lines.every((l) => l.op === "=") };
}
