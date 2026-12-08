import { appendFileSync, writeFileSync } from "node:fs";

export interface CostInfo {
  costUsd?: number;
  tokensIn?: number;
  tokensOut?: number;
  model?: string;
}

export class Recorder {
  private seq = 0;

  constructor(private path: string, opts: { agent: string; meta?: object }) {
    writeFileSync(path, "");
    this.write("session_start", { agent: opts.agent, meta: opts.meta });
  }

  private write(type: string, data: Record<string, unknown> = {}) {
    const event = { v: 1, seq: this.seq++, t: new Date().toISOString(), type, ...data };
    appendFileSync(this.path, JSON.stringify(event) + "\n");
  }

  prompt(text: string) { this.write("prompt", { text }); }
  response(text: string, info: CostInfo = {}) { this.write("response", { text, ...info }); }
  toolCall(name: string, args: unknown) { this.write("tool_call", { name, args }); }
  toolResult(name: string, result: unknown) { this.write("tool_result", { name, result }); }
  error(err: unknown) {
    const e = err instanceof Error ? err : new Error(String(err));
    this.write("error", { message: e.message, stack: e.stack });
  }
  close() { this.write("session_end"); }
}
