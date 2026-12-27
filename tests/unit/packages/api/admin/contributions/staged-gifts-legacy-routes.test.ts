import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));

const REPLACEMENT_ROUTES = [
  "apps/admin/app/api/admin/contributions/review/route.ts",
  "apps/admin/app/api/admin/contributions/relink/route.ts",
  "apps/admin/app/api/admin/contributions/approve/route.ts",
  "apps/admin/app/api/admin/contributions/auto-posting/route.ts",
  "apps/admin/app/api/admin/contributions/resolve-hold/route.ts",
  "apps/admin/app/api/admin/contributions/large-gift-threshold/route.ts",
] as const;

describe("staged gift route mounts", () => {
  it.each(REPLACEMENT_ROUTES)(
    "keeps replacement caller-token route mount %s",
    (relativePath) => {
      expect(existsSync(`${root}${relativePath}`)).toBe(true);
    },
  );
});
