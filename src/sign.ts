import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";

export interface Chain {
  /** "sha256" hash chain, or "hmac-sha256" when a key was used. */
  algo: "sha256" | "hmac-sha256";
  lines: number;
  /** Chain value after the last line, hex. */
  head: string;
}

function step(prev: string, line: string, key?: string): string {
  if (key) return createHmac("sha256", key).update(prev).update("\n").update(line).digest("hex");
  return createHash("sha256").update(prev).update("\n").update(line).digest("hex");
}

/** Chain over the non-empty lines of a .bbx file: each value depends on every line before it. */
export function chainOf(text: string, key?: string): Chain {
  let h = "";
  let n = 0;
  for (const line of text.split("\n")) {
    if (!line) continue;
    h = step(h, line, key);
    n++;
  }
  return { algo: key ? "hmac-sha256" : "sha256", lines: n, head: h };
}

export function signFile(path: string, key?: string): Chain {
  return chainOf(readFileSync(path, "utf8"), key);
}

export function verifyChain(path: string, expected: Chain, key?: string): { ok: boolean; reason?: string } {
  if (expected.algo === "hmac-sha256" && !key) return { ok: false, reason: "this file was signed with a key, so the key is needed to check it" };
  const now = chainOf(readFileSync(path, "utf8"), expected.algo === "hmac-sha256" ? key : undefined);
  if (now.lines !== expected.lines) return { ok: false, reason: `line count changed: signed ${expected.lines}, now ${now.lines}` };
  const a = Buffer.from(now.head);
  const b = Buffer.from(String(expected.head));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "contents changed since signing" };
  return { ok: true };
}
