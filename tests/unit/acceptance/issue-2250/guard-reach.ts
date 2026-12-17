import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

const directory = fileURLToPath(new URL("guard-reach/", import.meta.url));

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

function readFragment(filePath: string): z.infer<typeof fragmentSchema> {
  const text = readFileSync(filePath, "utf-8");
  let value: unknown;

  try {
    value = JSON.parse(text);
  } catch {
    throw new SyntaxError(`${filePath}: invalid JSON`);
  }

  const result = fragmentSchema.safeParse(value);

  if (!result.success) {
    const [issue] = result.error.issues;

    if (!issue) {
      throw result.error;
    }

    const reason =
      issue.path[0] === "reasons" ? "missing D-18 reason" : issue.message;

    throw new Error(`${filePath}: ${reason}`);
  }

  return result.data;
}

export function readGuardReach(root = directory): string[] {
  const entries = new Set<string>();

  for (const fileEntry of readdirSync(root, { withFileTypes: true })) {
    const file = fileEntry.name;

    if (fileEntry.isDirectory() || !file.endsWith(".json")) {
      throw new Error(`Unexpected guard-reach file: ${file}`);
    }

    const fragment = readFragment(path.join(root, file));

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
