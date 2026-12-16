import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { PHASE_18_PROTOTYPE_ROUTES } from "../../../../../../packages/api/src/document-cutover/plan";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));

const RETIRED_FILES = [
  "packages/api/src/admin/contributions/staged-gifts.ts",
  "apps/admin/app/api/admin/contributions/staged-gifts/route.ts",
  "apps/admin/app/api/admin/contributions/staged-gifts/[stagedGiftId]/route.ts",
  "apps/admin/app/api/admin/contributions/staged-gifts/[stagedGiftId]/approve/route.ts",
  "apps/admin/app/api/admin/contributions/staged-gifts/[stagedGiftId]/receipt/route.ts",
  "apps/admin/app/api/admin/contributions/staged-gifts/[stagedGiftId]/retry/route.ts",
] as const;

const REPLACEMENT_ROUTES = [
  "apps/admin/app/api/admin/contributions/review/route.ts",
  "apps/admin/app/api/admin/contributions/relink/route.ts",
  "apps/admin/app/api/admin/contributions/approve/route.ts",
  "apps/admin/app/api/admin/contributions/auto-posting/route.ts",
  "apps/admin/app/api/admin/contributions/resolve-hold/route.ts",
  "apps/admin/app/api/admin/contributions/large-gift-threshold/route.ts",
] as const;

describe("AL-2681 WP8b 2b: the five legacy staged-gift routes and their handler module are retired", () => {
  it.each(RETIRED_FILES)("deletes retired file %s", (relativePath) => {
    expect(existsSync(`${root}${relativePath}`)).toBe(false);
  });

  it.each(REPLACEMENT_ROUTES)(
    "keeps replacement caller-token route mount %s",
    (relativePath) => {
      expect(existsSync(`${root}${relativePath}`)).toBe(true);
    },
  );

  it("removes the ./admin/contributions/staged-gifts export from packages/api/package.json", () => {
    const pkg = z
      .object({ exports: z.looseObject({}).optional() })
      .parse(
        JSON.parse(readFileSync(`${root}packages/api/package.json`, "utf-8")),
      );

    expect(pkg.exports).not.toHaveProperty(
      "./admin/contributions/staged-gifts",
    );
  });

  it("drops the retired staged-gifts receipt route from PHASE_18_PROTOTYPE_ROUTES (contradiction 4)", () => {
    expect(PHASE_18_PROTOTYPE_ROUTES).not.toContain(
      "apps/admin/app/api/admin/contributions/staged-gifts/[stagedGiftId]/receipt/route.ts",
    );
  });

  it("removes the five retired staged-gifts route rows from docs/guides/architecture/runtime-map.md", () => {
    const runtimeMap = readFileSync(
      `${root}docs/guides/architecture/runtime-map.md`,
      "utf-8",
    );

    expect(runtimeMap).not.toContain("/api/admin/contributions/staged-gifts");
  });
});
