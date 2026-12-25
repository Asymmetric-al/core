import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATIONS = fileURLToPath(
  new URL("../../../supabase/migrations", import.meta.url),
);

const FUNCTION_TEXT =
  /create\s+(?:or\s+replace\s+)?function\s+([a-z_]+\.[a-z_0-9]+)\s*\(.*?\bas\s+(\$[a-z_]*\$)(.*?)\2/gis;

const COMMENT = /\/\*.*?\*\/|--[^\n]*/gs;

const CALL = /\b([a-z_]+\.[a-z_0-9]+)\s*\(/gi;

export function functionBodies(migrations: readonly string[]) {
  const bodies = new Map<string, string>();

  for (const sql of migrations) {
    for (const [, name = "", , body = ""] of sql.matchAll(FUNCTION_TEXT)) {
      bodies.set(name.toLowerCase(), body.replaceAll(COMMENT, " "));
    }
  }

  return bodies;
}

export function newestFunctionBodies() {
  return functionBodies(
    readdirSync(MIGRATIONS)
      .filter((file) => /^\d+_.*\.sql$/.test(file))
      .toSorted()
      .map((file) => readFileSync(path.join(MIGRATIONS, file), "utf-8")),
  );
}

export function reaches(
  bodies: ReadonlyMap<string, string>,
  from: string,
  target: string,
) {
  const seen = new Set<string>();
  const open = [from];

  for (let name = open.pop(); name !== undefined; name = open.pop()) {
    if (seen.has(name)) {
      continue;
    }

    seen.add(name);

    for (const [, called = ""] of (bodies.get(name) ?? "").matchAll(CALL)) {
      if (called.toLowerCase() === target) {
        return true;
      }

      open.push(called.toLowerCase());
    }
  }

  return false;
}
