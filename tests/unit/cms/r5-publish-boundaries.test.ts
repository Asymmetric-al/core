import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

import { canPublishWebStudio } from "../../../apps/admin/src/cms/access/tenant-context";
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
      entry.name === ".eve" ||
      entry.name === ".turbo" ||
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

function findFulfilBoundaryReferences(
  entries: ReadonlyArray<{ rel: string; text: string }>,
): {
  moduleImporters: string[];
  dbFunctionCallers: string[];
} {
  const moduleImporters: string[] = [];
  const dbFunctionCallers: string[] = [];
  for (const { rel, text } of entries) {
    if (rel === "packages/api/src/cms/publish/fulfil.ts") continue;
    if (
      /from\s+["'][^"']*cms\/publish\/fulfil["']/.test(text) ||
      /\bimport\s*\(\s*["'`][^"'`]*cms\/publish\/fulfil["'`]\s*\)/.test(text) ||
      /\bfulfilSitePublish\b/.test(text)
    ) {
      moduleImporters.push(rel);
    }
    if (/\bfulfil_site_publish\b/.test(text)) {
      dbFunctionCallers.push(rel);
    }
  }
  return { moduleImporters, dbFunctionCallers };
}

describe("AL-2680 R5d and R5e boundaries", () => {
  it("R5d: MediaNativeEditView follows server-resolved web_studio.publish capability rather than hard-coded role names or bypassing @asym/auth/context", () => {
    const viewSource = readFileSync(
      path.join(
        repoRoot,
        "apps/admin/src/cms-ui/web-studio/media/document/MediaNativeEditView.tsx",
      ),
      "utf8",
    );
    const strategySource = readFileSync(
      path.join(repoRoot, "apps/admin/src/cms/auth/supabase-strategy.ts"),
      "utf8",
    );
    const linksSource = readFileSync(
      path.join(repoRoot, "apps/admin/src/cms/collections/principal-links.ts"),
      "utf8",
    );
    expect(viewSource).not.toMatch(/staffRole\s*===\s*["']development["']/);
    expect(viewSource).not.toContain("@asym/auth/capabilities");
    expect(strategySource).toContain("canPublishWebStudio");
    expect(linksSource).toContain("canPublishWebStudio");

    const actor = (
      staffRole: "development" | "finance" | "member_care",
      isTenantAdmin: boolean,
    ) => ({
      userId: "00000000-0000-4000-8000-000000000001",
      tenantId: "00000000-0000-4000-8000-000000000002",
      assignmentId: "00000000-0000-4000-8000-000000000003",
      staffRole,
      isTenantAdmin,
    });
    expect(
      canContainMediaAsset({
        canPublish: canPublishWebStudio(actor("development", false)),
      }),
    ).toBe(true);
    expect(
      canContainMediaAsset({
        canPublish: canPublishWebStudio(actor("finance", true)),
      }),
    ).toBe(true);
    expect(
      canContainMediaAsset({
        canPublish: canPublishWebStudio(actor("finance", false)),
      }),
    ).toBe(false);
    expect(
      canContainMediaAsset({
        canPublish: canPublishWebStudio(actor("member_care", false)),
      }),
    ).toBe(false);
    expect(
      canContainMediaAsset({ staffRole: "development", isTenantAdmin: false }),
    ).toBe(false);
    expect(canContainMediaAsset(null)).toBe(false);
  });

  it("R5e, A7(c), and B3: fulfilSitePublish and fulfil_site_publish are fenced in application and package code (tests are exempt)", () => {
    const files = [
      ...collectSourceFiles(path.join(repoRoot, "apps")),
      ...collectSourceFiles(path.join(repoRoot, "packages")),
    ];
    const scanned = files.map((rel) => ({
      rel,
      text: readFileSync(path.join(repoRoot, rel), "utf8"),
    }));
    const actual = findFulfilBoundaryReferences(scanned);
    expect(actual.moduleImporters).toEqual([
      "apps/admin/src/cms/publish-endpoints.ts",
    ]);
    expect(actual.dbFunctionCallers).toEqual([]);

    const planted = findFulfilBoundaryReferences([
      {
        rel: "apps/admin/src/cms/rogue-dynamic.ts",
        text: 'const mod = await import("@asym/api/cms/publish/fulfil");',
      },
      {
        rel: "packages/api/src/cms/rogue-symbol.ts",
        text: "export const run = () => fulfilSitePublish({} as never);",
      },
      {
        rel: "apps/admin/src/cms/rogue-rpc.ts",
        text: 'await client.rpc("fulfil_site_publish", {});',
      },
      {
        rel: "packages/api/src/cms/rogue-sql.ts",
        text: "const sql = `select public.fulfil_site_publish()`;",
      },
    ]);
    expect(planted.moduleImporters).toEqual([
      "apps/admin/src/cms/rogue-dynamic.ts",
      "packages/api/src/cms/rogue-symbol.ts",
    ]);
    expect(planted.dbFunctionCallers).toEqual([
      "apps/admin/src/cms/rogue-rpc.ts",
      "packages/api/src/cms/rogue-sql.ts",
    ]);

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

    const rootEslint = readFileSync(
      path.join(repoRoot, "eslint.config.mjs"),
      "utf8",
    );
    expect(rootEslint).toContain("apps/admin/src/cms/publish-endpoints.ts");
    expect(rootEslint).toContain("fulfilPublish");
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

  it("N7: root eslint.config.mjs preserves stricter UI-layer and cms-ui import boundaries on test files", async () => {
    const eslint = new ESLint({
      cwd: repoRoot,
      overrideConfigFile: path.join(repoRoot, "eslint.config.mjs"),
    });

    const lintRestrictedMessages = async (
      filePath: string,
      code: string,
    ): Promise<string[]> => {
      const results = await eslint.lintText(code, {
        filePath: path.join(repoRoot, filePath),
      });
      return results.flatMap((result) =>
        result.messages
          .filter((message) => message.ruleId === "no-restricted-imports")
          .map((message) => message.message),
      );
    };

    const uiSupabase = await lintRestrictedMessages(
      "packages/ui/components/sample.test.tsx",
      'import { createClient } from "@supabase/supabase-js";\nexport const x = createClient;\n',
    );
    expect(uiSupabase.some((m) => m.includes("@supabase/*"))).toBe(true);

    const uiAdminDb = await lintRestrictedMessages(
      "apps/admin/features/sample.test.tsx",
      'import { createAdminClient } from "@asym/database/supabase/admin";\nexport const x = createAdminClient;\n',
    );
    expect(uiAdminDb.some((m) => m.includes("admin database client"))).toBe(
      true,
    );

    const cmsUiMotion = await lintRestrictedMessages(
      "apps/admin/src/cms-ui/sample.test.tsx",
      'import { motion } from "motion/react";\nexport const x = motion;\n',
    );
    expect(cmsUiMotion).toEqual([]);

    const allowedEndpoint = await lintRestrictedMessages(
      "apps/admin/src/cms/publish-endpoints.ts",
      'import { fulfilSitePublish } from "@asym/api/cms/publish/fulfil";\nexport const x = fulfilSitePublish;\n',
    );
    expect(allowedEndpoint).toEqual([]);

    const disallowedApp = await lintRestrictedMessages(
      "apps/admin/src/cms/other-caller.ts",
      'import { fulfilSitePublish } from "@asym/api/cms/publish/fulfil";\nexport const x = fulfilSitePublish;\n',
    );
    expect(disallowedApp.some((m) => m.includes("fulfilSitePublish"))).toBe(
      true,
    );
  });
});
