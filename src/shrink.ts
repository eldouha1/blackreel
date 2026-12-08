import { diagnose, Finding } from "./diagnose.js";
import type { Ev } from "./diff.js";

export interface Predicate {
  /** Keep a recording that still has an error event whose message matches this. */
  errorMatches?: RegExp;
  /** Keep a recording that still has a diagnose finding with this code. */
  finding?: Finding["code"];
}

export function holds(events: Ev[], p: Predicate): boolean {
  if (p.errorMatches && events.some((e) => e.type === "error" && p.errorMatches!.test(String(e.message)))) return true;
  if (p.finding && diagnose(events).some((f) => f.code === p.finding)) return true;
  return false;
}

/**
 * Delta debugging (ddmin) over the events between session_start and session_end. Finds a small
 * subset of the recorded events for which the predicate is still true. The predicate looks only at
 * recorded events, so the result is the same every run. The agent and the model are NOT re-run.
 * The result is "1-minimal": removing any single remaining event makes the predicate false.
 */
export function shrink(events: Ev[], p: Predicate): Ev[] {
  if (!holds(events, p)) throw new Error("The predicate is already false for this recording, so there is nothing to shrink.");
  const head = events[0]?.type === "session_start" ? [events[0]] : [];
  const tail = events.length > 1 && events[events.length - 1].type === "session_end" ? [events[events.length - 1]] : [];
  let body = events.slice(head.length, events.length - tail.length);
  const test = (b: Ev[]) => holds([...head, ...b, ...tail], p);
  let n = 2;
  while (body.length >= 2) {
    const size = Math.ceil(body.length / n);
    const chunks: Ev[][] = [];
    for (let i = 0; i < body.length; i += size) chunks.push(body.slice(i, i + size));
    let reduced = false;
    for (let i = 0; i < chunks.length && !reduced; i++) {
      if (test(chunks[i])) { body = chunks[i]; n = 2; reduced = true; }
    }
    for (let i = 0; i < chunks.length && !reduced; i++) {
      const rest = chunks.filter((_, j) => j !== i).flat();
      if (test(rest)) { body = rest; n = Math.max(n - 1, 2); reduced = true; }
    }
    if (!reduced) {
      if (n >= body.length) break;
      n = Math.min(n * 2, body.length);
    }
  }
  return [...head, ...body, ...tail].map((e, i) => ({ ...e, seq: i }));
}
