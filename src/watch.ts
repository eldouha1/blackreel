import { checkRules } from "./assert.js";
import type { Rule } from "./assert.js";
import { diagnose, describe } from "./diagnose.js";
import type { Ev } from "./diff.js";

/** Rules that can only get worse as a session grows, so a failure is final the moment it appears. */
const LIVE = new Set(["no_error", "max_cost_usd", "max_tokens_in", "max_tokens_out", "max_duration_s", "max_calls", "never_call", "no_finding", "response_not_matches"]);

export function liveRules(rules: Rule[]): { live: Rule[]; skipped: string[] } {
  const live = rules.filter((r) => LIVE.has(r.rule));
  const skipped = rules.filter((r) => !LIVE.has(r.rule)).map((r) => r.rule);
  return { live, skipped };
}

/**
 * Feed it events as they arrive. It returns only alerts it has not raised before: new diagnose
 * findings and newly broken rules. It checks the same deterministic rules as `diagnose` and `assert`.
 */
export class Watcher {
  private events: Ev[] = [];
  private seen = new Set<string>();
  violations = 0;
  constructor(private rules: Rule[] = [], private lang: "en" | "ar" = "en") {}

  push(batch: Ev[]): string[] {
    this.events.push(...batch);
    const out: string[] = [];
    for (const f of diagnose(this.events)) {
      const key = `f:${f.code}:${f.seq}`;
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      out.push(`!! ${describe(f, this.lang)}`);
    }
    if (this.rules.length) {
      for (const r of checkRules(this.events, this.rules)) {
        if (r.ok) continue;
        const key = `r:${r.rule}`;
        if (this.seen.has(key)) continue;
        this.seen.add(key);
        this.violations++;
        out.push(`!! RULE BROKEN  ${r.rule}  (${r.detail})`);
      }
    }
    return out;
  }
}
