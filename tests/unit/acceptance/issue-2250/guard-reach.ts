import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const directory = fileURLToPath(new URL("./guard-reach/", import.meta.url));

export function readGuardReach(root = directory): string[] {
  const entries = new Set<string>();
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const file = entry.name;
    if (entry.isDirectory() || !file.endsWith(".json"))
      throw new Error("Unexpected guard-reach file: " + file);
    const fragment = JSON.parse(readFileSync(join(root, file), "utf8"));
    if (
      !Array.isArray(fragment.reasons) ||
      !fragment.reasons.length ||
      !fragment.reasons.every(
        (reason: unknown) => typeof reason === "string" && reason.trim(),
      )
    )
      throw new Error(file + ": missing D-18 reason");
    if (!Array.isArray(fragment.entries) || !fragment.entries.length)
      throw new Error(file + ": expected at least one catalog grant");
    for (const entry of fragment.entries) {
      if (typeof entry !== "string" || !entry.trim() || entry !== entry.trim())
        throw new Error(file + ": invalid catalog grant");
      if (entries.has(entry))
        throw new Error(file + ": duplicate grant " + entry);
      entries.add(entry);
    }
  }
  if (!entries.size) throw new Error("No guard-reach fragments");
  return [...entries].sort();
}
