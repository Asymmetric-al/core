import { existsSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import vitestConfig from "../../../vitest.config.mts";

const repoRoot = process.cwd();

const DONOR_UNIT_SMOKE_FILES = [
  "tests/unit/apps/donor/donor-history-tanstack.test.ts",
  "tests/unit/apps/donor/next-config-images.test.ts",
  "tests/unit/apps/donor/overview-summary-retry.test.tsx",
] as const;

const MISSIONARY_UNIT_SMOKE_FILES = [
  "tests/unit/apps/missionary/donors-page-view-model-contract.test.ts",
  "tests/unit/apps/missionary/donors-tanstack.test.ts",
  "tests/unit/apps/missionary/app/access.test.ts",
] as const;

describe("donor and missionary unit smoke contract", () => {
  it("keeps baseline donor app unit smoke files on disk", () => {
    for (const relativePath of DONOR_UNIT_SMOKE_FILES) {
      expect(relativePath).toMatch(/^tests\/unit\/.+\.test\.tsx?$/);
      expect(existsSync(path.join(repoRoot, relativePath))).toBe(true);
    }
  });

  it("keeps baseline missionary app unit smoke files on disk", () => {
    for (const relativePath of MISSIONARY_UNIT_SMOKE_FILES) {
      expect(relativePath).toMatch(/^tests\/unit\/.+\.test\.tsx?$/);
      expect(existsSync(path.join(repoRoot, relativePath))).toBe(true);
    }
  });

  it("includes tests/unit in vitest discovery", () => {
    const include = vitestConfig.test?.include;

    expect(include).toEqual(
      expect.arrayContaining([
        "tests/unit/**/*.test.ts",
        "tests/unit/**/*.test.tsx",
      ]),
    );
  });

  it("loads unit-env setup before app unit tests run", () => {
    const setupFiles = vitestConfig.test?.setupFiles;

    expect(setupFiles).toContain("./tests/setup/unit-env.ts");
    expect(existsSync(path.join(repoRoot, "tests/setup/unit-env.ts"))).toBe(
      true,
    );
  });
});
