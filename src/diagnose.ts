import type { Ev } from "./diff.js";

export type Lang = "en" | "ar";

export interface Finding {
  code: "loop" | "rate_limit" | "context_overflow" | "unknown_tool" | "bad_tool_args" | "cost_spike" | "error";
  /** seq of the first event involved */
  seq: number;
  params: Record<string, string | number>;
}

function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)]));
  return v;
}
const callKey = (e: Ev) => `${e.name}:${JSON.stringify(canon(e.args ?? {}))}`;

const RATE = /\b429\b|rate.?limit|too many requests|quota/i;
const CONTEXT = /context.?(length|window)|maximum context|too many tokens|prompt is too long|token limit|exceeds the (model|maximum)/i;

function defsByName(events: Ev[]): Map<string, any> {
  const m = new Map<string, any>();
  for (const e of events) {
    if (e.type !== "tools" || !Array.isArray(e.defs)) continue;
    for (const d of e.defs) {
      const name = d?.function?.name ?? d?.name;
      const schema = d?.function?.parameters ?? d?.input_schema ?? d?.parameters;
      if (name) m.set(name, schema ?? {});
    }
  }
  return m;
}

/**
 * Deterministic checks only: the same file always gives the same findings. Nothing here asks a
 * model, so it finds patterns, not causes it cannot see in the file.
 */
export function diagnose(events: Ev[]): Finding[] {
  const out: Finding[] = [];
  const calls = events.filter((e) => e.type === "tool_call");

  // 1. Loop: the same tool call with the same arguments 3 or more times.
  const counts = new Map<string, { n: number; first: number; name: string }>();
  for (const c of calls) {
    const k = callKey(c);
    const cur = counts.get(k) ?? { n: 0, first: c.seq, name: String(c.name) };
    cur.n++;
    counts.set(k, cur);
  }
  for (const e of events) {
    if (e.type === "error" && RATE.test(String(e.message))) {
      const later = calls.filter((c) => c.seq > e.seq)[0];
      out.push({ code: "rate_limit", seq: e.seq, params: { retried: later ? "yes" : "no" } });
    }
  }
  for (const [k, v] of counts) {
    if (v.n >= 3) out.push({ code: "loop", seq: v.first, params: { tool: v.name, times: v.n } });
  }

  // 2. Context overflow: an error that says so.
  for (const e of events) {
    if (e.type === "error" && CONTEXT.test(String(e.message))) out.push({ code: "context_overflow", seq: e.seq, params: {} });
  }

  // 3. Tool calls that do not match the recorded definitions.
  const defs = defsByName(events);
  if (defs.size > 0) {
    for (const c of calls) {
      const name = String(c.name);
      if (!defs.has(name)) {
        out.push({ code: "unknown_tool", seq: c.seq, params: { tool: name } });
        continue;
      }
      const schema = defs.get(name);
      const props = schema?.properties && typeof schema.properties === "object" ? Object.keys(schema.properties) : null;
      const args = c.args && typeof c.args === "object" && !Array.isArray(c.args) ? Object.keys(c.args as object) : [];
      const extra = props ? args.filter((a) => !props.includes(a)) : [];
      const missing = Array.isArray(schema?.required) ? (schema.required as string[]).filter((r) => !args.includes(r)) : [];
      if (extra.length || missing.length) {
        out.push({ code: "bad_tool_args", seq: c.seq, params: { tool: name, detail: [extra.length ? `unknown argument ${extra.join(", ")}` : "", missing.length ? `missing ${missing.join(", ")}` : ""].filter(Boolean).join("; ") } });
      }
    }
  }

  // 4. Cost spike: one reply costs at least 4 times the median of the others (and over a cent).
  const costs = events.filter((e) => e.type === "response" && typeof e.costUsd === "number");
  if (costs.length >= 4) {
    const sorted = costs.map((e) => e.costUsd as number).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    for (const e of costs) {
      const c = e.costUsd as number;
      if (c > 0.01 && median > 0 && c >= median * 4) out.push({ code: "cost_spike", seq: e.seq, params: { cost: c.toFixed(4), median: median.toFixed(4) } });
    }
  }

  // 5. Any other error, if nothing above explained one.
  const explained = new Set(out.filter((f) => f.code === "rate_limit" || f.code === "context_overflow").map((f) => f.seq));
  for (const e of events) {
    if (e.type === "error" && !explained.has(e.seq)) out.push({ code: "error", seq: e.seq, params: { message: String(e.message).slice(0, 120) } });
  }
  return out.sort((a, b) => a.seq - b.seq);
}

const EN: Record<Finding["code"], (p: any) => string> = {
  loop: (p) => `The agent called ${p.tool} with the same arguments ${p.times} times, so it is probably stuck in a loop.`,
  rate_limit: (p) => (p.retried === "yes" ? "The provider rate-limited a request and the agent kept going with a retry." : "The provider rate-limited a request and the run did not continue with another call."),
  context_overflow: () => "The conversation grew past the model's context limit.",
  unknown_tool: (p) => `The model called a tool that is not in its tool list: ${p.tool}.`,
  bad_tool_args: (p) => `The model passed arguments to ${p.tool} that do not match its definition (${p.detail}).`,
  cost_spike: (p) => `One reply cost $${p.cost}, at least 4 times the usual $${p.median}.`,
  error: (p) => `The run hit an error: ${p.message}`,
};

const AR: Record<Finding["code"], (p: any) => string> = {
  loop: (p) => `استدعى الوكيل الأداة ${p.tool} بنفس المعطيات ${p.times} مرات، فالأرجح أنه عالق في حلقة.`,
  rate_limit: (p) => (p.retried === "yes" ? "حدّ المزوّد من عدد الطلبات ثم واصل الوكيل بمحاولة جديدة." : "حدّ المزوّد من عدد الطلبات ولم يواصل التشغيل بطلب آخر."),
  context_overflow: () => "تجاوزت المحادثة حدّ السياق الذي يقبله النموذج.",
  unknown_tool: (p) => `استدعى النموذج أداة غير موجودة في قائمة أدواته: ${p.tool}.`,
  bad_tool_args: (p) => `أرسل النموذج إلى ${p.tool} معطيات لا تطابق تعريفها (${p.detail}).`,
  cost_spike: (p) => `كلّف رد واحد ${p.cost} دولار، أي ما لا يقل عن 4 أضعاف المعتاد (${p.median}).`,
  error: (p) => `واجه التشغيل خطأ: ${p.message}`,
};

export function describe(f: Finding, lang: Lang = "en"): string {
  const t = (lang === "ar" ? AR : EN)[f.code](f.params);
  return `@${f.seq}  ${t}`;
}
