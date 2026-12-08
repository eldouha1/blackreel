import { existsSync } from "node:fs";

/** Refuse to overwrite an existing file unless the caller said it is fine. */
export function guardOverwrite(path: string, force = false): void {
  if (!force && existsSync(path)) {
    throw new Error(`${path} already exists. Pick another file name, or pass --force to overwrite it.`);
  }
}
