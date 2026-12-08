import { readFileSync, writeFileSync } from "node:fs";

export interface Rule {
  name: string;
  pattern: RegExp;
}

/** Common secret formats. Each match is replaced with [REDACTED:<name>]. */
export const DEFAULT_RULES: Rule[] = [
  { name: "private-key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { name: "anthropic-key", pattern: /sk-ant-[A-Za-z0-9_-]{20,}/g },
  { name: "openai-key", pattern: /sk-(?:proj-)?[A-Za-z0-9_-]{20,}/g },
  { name: "github-token", pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|github_pat_[A-Za-z0-9_]{40,}/g },
  { name: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { name: "google-api-key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: "slack-token", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { name: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { name: "bearer", pattern: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{20,}/g },
];

export const EMAIL_RULE: Rule = { name: "email", pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g };

/** Optional: the user folder in file paths, such as /home/ana, /Users/ana or C:\\Users\\ana. Only that part is replaced. */
export const PATH_RULE: Rule = { name: "path", pattern: /(?:\/home\/|\/Users\/)[^\/\s"']+|[A-Za-z]:\\Users\\[^\\\s"']+/g };

export interface RedactResult {
  count: number;
  byRule: Record<string, number>;
}

function redactString(s: string, rules: Rule[], res: RedactResult): string {
  let out = s;
  for (const r of rules) {
    out = out.replace(r.pattern, (m, g1) => {
      res.count++;
      res.byRule[r.name] = (res.byRule[r.name] ?? 0) + 1;
      // keep the "Bearer " prefix so the line stays readable
      return (r.name === "bearer" && typeof g1 === "string" ? g1 : "") + `[REDACTED:${r.name}]`;
    });
  }
  return out;
}

function redactValue(v: unknown, rules: Rule[], res: RedactResult): unknown {
  if (typeof v === "string") return redactString(v, rules, res);
  if (Array.isArray(v)) return v.map((x) => redactValue(x, rules, res));
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = redactValue(x, rules, res);
    return o;
  }
  return v;
}

/** Load extra rules from a JSON file: [{ "name": "my-id", "pattern": "cust_[0-9]+" }] */
export function loadRules(path: string): Rule[] {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(raw)) throw new Error("rules file must be a JSON array");
  return raw.map((r: any) => {
    if (typeof r?.name !== "string" || typeof r?.pattern !== "string") {
      throw new Error('each rule needs a string "name" and "pattern"');
    }
    return { name: r.name, pattern: new RegExp(r.pattern, "g") };
  });
}

/** Redact a .bbx file. Structure, seq and timestamps are kept; only string values change. */
export function redactFile(inPath: string, outPath: string, rules: Rule[]): RedactResult {
  const res: RedactResult = { count: 0, byRule: {} };
  const lines = readFileSync(inPath, "utf8").split("\n").filter(Boolean);
  const out = lines.map((line) => JSON.stringify(redactValue(JSON.parse(line), rules, res)));
  writeFileSync(outPath, out.join("\n") + "\n");
  return res;
}

/** Redact one value (for example an event) in memory. Used by the recorder when recording with redaction on. */
export function redactEvent<T>(v: T, rules: Rule[]): T {
  return redactValue(v, rules, { count: 0, byRule: {} }) as T;
}
