import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

const directory = fileURLToPath(new URL("./guard-reach/", import.meta.url));

const fragmentSchema = z.object({
  reasons: z
    .array(z.string().refine((reason) => reason.trim().length > 0))
    .min(1),
  entries: z
    .array(
      z
        .string()
        .refine(
          (grant) => grant.length > 0 && grant === grant.trim(),
          "invalid catalog grant",
        ),
    )
    .min(1, "expected at least one catalog grant"),
});

function readFragment(path: string): z.infer<typeof fragmentSchema> {
  const text = readFileSync(path, "utf-8");
  let value: unknown;

  try {
    value = JSON.parse(text);
  } catch {
    throw new SyntaxError(`${path}: invalid JSON`);
  }

  const result = fragmentSchema.safeParse(value);

  if (!result.success) {
    const issue = result.error.issues[0]!;

    const reason =
      issue.path[0] === "reasons" ? "missing D-18 reason" : issue.message;

    throw new Error(`${path}: ${reason}`);
  }

  return result.data;
}

export function readGuardReach(root = directory): string[] {
  const entries = new Set<string>();

  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const file = entry.name;

    if (entry.isDirectory() || !file.endsWith(".json")) {
      throw new Error(`Unexpected guard-reach file: ${file}`);
    }

    const fragment = readFragment(join(root, file));

    for (const entry of fragment.entries) {
      if (entries.has(entry)) {
        throw new Error(`${file}: duplicate grant ${entry}`);
      }

      entries.add(entry);
    }
  }

  if (!entries.size) {
    throw new Error(`${root}: no guard-reach fragments`);
  }

  return [...entries].sort();
}
