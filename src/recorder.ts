import { appendFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { guardOverwrite } from "./safe.js";
import { redactEvent } from "./redact.js";
import type { Rule } from "./redact.js";

/** Drop the local working folder and home folder from a stack trace so a shared file does not show them. */
export function cleanStack(stack: string | undefined): string | undefined {
  if (!stack) return stack;
  let out = stack;
  for (const [dir, repl] of [[process.cwd(), "."], [homedir(), "~"]] as const) {
    if (dir && dir.length > 1) out = out.split(dir).join(repl);
  }
  return out;
}

export interface CostInfo {
  costUsd?: number;
  tokensIn?: number;
  tokensOut?: number;
  model?: string;
}

export class Recorder {
  private seq = 0;
  private redactRules: Rule[] | undefined;

  /** An existing file is never overwritten unless `overwrite` is true. */
  constructor(private path: string, opts: { agent: string; meta?: object; overwrite?: boolean; redact?: Rule[] }) {
    this.redactRules = opts.redact;
    guardOverwrite(path, opts.overwrite);
    writeFileSync(path, "");
    this.write("session_start", { agent: opts.agent, meta: opts.meta });
  }

  private write(type: string, data: Record<string, unknown> = {}) {
    let event: Record<string, unknown> = { v: 1, seq: this.seq++, t: new Date().toISOString(), type, ...data };
    if (this.redactRules) event = redactEvent(event, this.redactRules);
    appendFileSync(this.path, JSON.stringify(event) + "\n");
  }

  tools(defs: unknown[]) { this.write("tools", { defs }); }
  prompt(text: string, role?: "system" | "user") { this.write("prompt", role ? { text, role } : { text }); }
  response(text: string, info: CostInfo = {}) { this.write("response", { text, ...info }); }
  toolCall(name: string, args: unknown, id?: string) { this.write("tool_call", id ? { name, args, id } : { name, args }); }
  toolResult(name: string, result: unknown) { this.write("tool_result", { name, result }); }
  /**
   * Run a tool function and record the call, the result (or error) and how long it took.
   * The original error is re-thrown, so your agent behaves the same.
   */
  async wrap<T>(name: string, args: unknown, fn: () => Promise<T> | T): Promise<T> {
    this.toolCall(name, args);
    const start = Date.now();
    try {
      const result = await fn();
      this.write("tool_result", { name, result, durationMs: Date.now() - start });
      return result;
    } catch (err) {
      this.error(err);
      throw err;
    }
  }

  error(err: unknown) {
    const e = err instanceof Error ? err : new Error(String(err));
    this.write("error", { message: e.message, stack: cleanStack(e.stack) });
  }
  close() { this.write("session_end"); }
}
