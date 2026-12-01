import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { canContainMediaAsset } from "../../../apps/admin/src/cms-ui/web-studio/media/document/MediaNativeEditView";

import { baseConfig } from "../../../tooling/eslint-config/base.mjs";
import {
  appRestrictedImports,
  restrictedImports,
} from "../../../tooling/eslint-config/restricted-imports.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === ".next" ||
      entry.name === "dist" ||
      entry.name === "build"
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, out);
    } else if (/\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) {
      const rel = path.relative(repoRoot, full).replaceAll("\\", "/");
      if (
        !rel.includes("/tests/") &&
        !rel.includes("/__tests__/") &&
        !/\.test\.[a-z]+$/i.test(rel)
      ) {
        out.push(rel);
      }
    }
  }
  return out;
}

describe("AL-2680 R5d and R5e boundaries", () => {
  it("R5d: MediaNativeEditView gates MediaContainButton from @asym/auth/capabilities rather than hard-coded role names", () => {
    const source = readFileSync(
      path.join(
        repoRoot,
        "apps/admin/src/cms-ui/web-studio/media/document/MediaNativeEditView.tsx",
      ),
      "utf8",
    );
    expect(source).toContain("@asym/auth/capabilities");
    expect(source).toContain("web_studio.publish");
    expect(source).not.toMatch(/staffRole\s*===\s*["']development["']/);
    expect(
      canContainMediaAsset({ staffRole: "development", isTenantAdmin: false }),
    ).toBe(true);
    expect(
      canContainMediaAsset({ staffRole: "finance", isTenantAdmin: true }),
    ).toBe(true);
    expect(
      canContainMediaAsset({ staffRole: "finance", isTenantAdmin: false }),
    ).toBe(false);
    expect(
      canContainMediaAsset({ staffRole: "member_care", isTenantAdmin: false }),
    ).toBe(false);
    expect(canContainMediaAsset(null)).toBe(false);
  });

  it("R5e: fulfilSitePublish is imported only by apps/admin/src/cms/publish-endpoints.ts and blocked everywhere else by ESLint", () => {
    const files = [
      ...collectSourceFiles(path.join(repoRoot, "apps")),
      ...collectSourceFiles(path.join(repoRoot, "packages")),
    ];
    const importers: string[] = [];
    for (const rel of files) {
      if (rel === "packages/api/src/cms/publish/fulfil.ts") continue;
      const text = readFileSync(path.join(repoRoot, rel), "utf8");
      if (
        /from\s+["'][^"']*cms\/publish\/fulfil["']/.test(text) ||
        /import\s*\([^)]*cms\/publish\/fulfil/.test(text) ||
        /fulfilSitePublish/.test(text)
      ) {
        importers.push(rel);
      }
    }
    expect(importers).toEqual(["apps/admin/src/cms/publish-endpoints.ts"]);

    const [, baseRule] = restrictedImports() as [
      string,
      { patterns: Array<{ group: string[] }> },
    ];
    const [, appRule] = appRestrictedImports() as [
      string,
      { patterns: Array<{ group: string[] }> },
    ];
    const hasBan = (patterns: Array<{ group: string[] }>) =>
      patterns.some((p) => p.group.includes("@asym/api/cms/publish/fulfil"));
    expect(hasBan(baseRule.patterns)).toBe(true);
    expect(hasBan(appRule.patterns)).toBe(true);

    const exceptionBlock = baseConfig.find(
      (entry) =>
        Array.isArray(entry.files) &&
        entry.files.some((pattern: string) =>
          pattern.includes("publish-endpoints.ts"),
        ),
    );
    expect(exceptionBlock).toBeDefined();
  });

  it("R4: apps/admin/src/cms delegates publish head, release, and default-reach reads to packages/api/src/cms/publish/reads.ts", () => {
    for (const rel of [
      "apps/admin/src/cms/publish-endpoints.ts",
      "apps/admin/src/cms/tenancy/core-session.ts",
    ]) {
      const text = readFileSync(path.join(repoRoot, rel), "utf8");
      expect(text, rel).not.toMatch(
        /\.from\(["'](?:site_release_heads|site_releases|publication_reach_defaults)["']\)/,
      );
    }
  });
});
