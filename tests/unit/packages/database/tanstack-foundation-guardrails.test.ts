import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { describe, expect, it } from "vitest";

const adminPackageJsonPath = fileURLToPath(
  new URL("../../../../apps/admin/package.json", import.meta.url),
);

const hooksPath = fileURLToPath(
  new URL(
    "../../../../packages/database/hooks/missionary-donors.ts",
    import.meta.url,
  ),
);

describe("TanStack foundation guardrails", () => {
  it("keeps TanStack DB ownership in shared packages instead of the admin app", () => {
    const packageJson = z
      .object({ dependencies: z.record(z.string(), z.string()) })
      .parse(JSON.parse(readFileSync(adminPackageJsonPath, "utf-8")));

    expect(packageJson.dependencies).not.toHaveProperty("@tanstack/db");
  });

  it("does not disable TypeScript checking in shared TanStack DB sources", () => {
    const hooksSource = readFileSync(hooksPath, "utf-8");

    expect(hooksSource).not.toMatch(/@ts-nocheck/);
  });
});
