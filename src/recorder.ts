import { appendFileSync, writeFileSync } from "node:fs";
import { guardOverwrite } from "./safe.js";

export interface CostInfo {
  costUsd?: number;
  tokensIn?: number;
  tokensOut?: number;
  model?: string;
}

export class Recorder {
  private seq = 0;

  /** An existing file is never overwritten unless `overwrite` is true. */
  constructor(private path: string, opts: { agent: string; meta?: object; overwrite?: boolean }) {
    guardOverwrite(path, opts.overwrite);
    writeFileSync(path, "");
    this.write("session_start", { agent: opts.agent, meta: opts.meta });
  }

  private write(type: string, data: Record<string, unknown> = {}) {
    const event = { v: 1, seq: this.seq++, t: new Date().toISOString(), type, ...data };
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
    this.write("error", { message: e.message, stack: e.stack });
  }
  close() { this.write("session_end"); }
}
