import { existsSync, readFileSync } from "node:fs";
import nodePath from "node:path";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

const repoRoot = nodePath.join(import.meta.dirname, "../../..");

const boneyardApps = ["admin", "missionary"] as const;

const expectedBoneyardBuildScriptOrigins = {
  "boneyard:admin": "http://localhost:3030",
  "boneyard:missionary": "http://localhost:4000",
  "boneyard:admin:force": "http://localhost:3030",
  "boneyard:missionary:force": "http://localhost:4000",
} as const;

function readRepoFile(relativePath: string): string {
  return readFileSync(nodePath.join(repoRoot, relativePath), "utf-8");
}

function packageScripts() {
  return z
    .object({ scripts: z.record(z.string(), z.string()) })
    .parse(JSON.parse(readRepoFile("package.json"))).scripts;
}

function boneyardBuildScripts() {
  return Object.fromEntries(
    Object.entries(packageScripts()).filter(([key]) =>
      key.startsWith("boneyard:"),
    ),
  );
}

describe("boneyard maintenance contract", () => {
  it("runs Missionary account-frame regressions in the hosted smoke suite", () => {
    const scripts = packageScripts();
    const smoke = scripts["test:e2e:boneyard:missionary"];
    assert.isDefined(smoke);
    expect(smoke.split(/\s+/)).toContain(
      "tests/e2e/missionary-account-frame.spec.ts",
    );
    expect(readRepoFile(".github/workflows/ci-integration.yml")).toMatch(
      /^\s*run: bun run test:e2e:boneyard:missionary --max-failures=1\s*$/m,
    );
  });

  it("pins boneyard-js at 1.10.0 in app and UI packages", () => {
    for (const relativePath of [
      "apps/admin/package.json",
      "apps/missionary/package.json",
      "packages/ui/package.json",
    ]) {
      const versions = z.record(z.string(), z.string()).optional();

      const pkg = z
        .object({
          devDependencies: versions,
          dependencies: versions,
          peerDependencies: versions,
        })
        .parse(JSON.parse(readRepoFile(relativePath)));

      const version =
        pkg.devDependencies?.["boneyard-js"] ??
        pkg.dependencies?.["boneyard-js"] ??
        pkg.peerDependencies?.["boneyard-js"];

      expect(version, relativePath).toBe("1.10.0");
    }
  });

  it("uses origin-only URLs in root boneyard build scripts, with no donor capture script (AL-2676: the donor capture route is gone)", () => {
    const scripts = boneyardBuildScripts();

    const buildScripts = Object.entries(scripts).filter(([, command]) =>
      /\bboneyard-js(?:@[^\s]+)?\s+build\s/.test(command),
    );

    const origins = new Map(Object.entries(expectedBoneyardBuildScriptOrigins));
    const expectedNames = Object.keys(expectedBoneyardBuildScriptOrigins);

    expect(buildScripts.map(([name]) => name).toSorted()).toEqual(
      expectedNames.toSorted(),
    );

    for (const [name, command] of buildScripts) {
      const origin = origins.get(name);
      assert.isDefined(origin);

      expect(command, name).toContain(
        `bunx boneyard-js@1.10.0 build ${origin}`,
      );
      expect(command, name).not.toMatch(/\/boneyard\//);
    }
  });

  it("keeps one TypeScript Boneyard registry per app", () => {
    for (const app of boneyardApps) {
      const registryPath = `apps/${app}/bones/registry.ts`;
      const legacyRegistryPath = `apps/${app}/bones/registry.js`;
      const registrySource = readRepoFile(registryPath);

      expect(
        existsSync(nodePath.join(repoRoot, legacyRegistryPath)),
        legacyRegistryPath,
      ).toBe(false);
      expect(registrySource, registryPath).toMatch(
        /import\s+{\s*registerBones\s*}\s+from\s+['"]boneyard-js['"]/,
      );
      expect(registrySource, registryPath).toMatch(
        /import\s+{\s*configureBoneyard\s*}\s+from\s+['"]boneyard-js\/react['"]/,
      );
    }
  });

  it("keeps no Boneyard bones or runtime dependency in the donor app (AL-2676: the donor capture route is gone)", () => {
    expect(existsSync(nodePath.join(repoRoot, "apps/donor/bones"))).toBe(false);

    const donorPackage = z
      .object({ dependencies: z.record(z.string(), z.string()).optional() })
      .parse(JSON.parse(readRepoFile("apps/donor/package.json")));

    expect(donorPackage.dependencies?.["boneyard-js"]).toBeUndefined();
    expect(readRepoFile("apps/donor/next.config.ts")).not.toContain(
      "boneyard-js",
    );
  });

  it("marks public boneyard capture routes as noindex (AL-2676: donor capture route removed)", () => {
    const captureRoutes = [
      {
        path: "apps/admin/app/(auth)/boneyard/contributions/page.tsx",
        label: "admin contributions",
      },
      {
        path: "apps/missionary/app/boneyard/tasks/layout.tsx",
        label: "missionary tasks layout",
      },
    ];

    for (const { path, label } of captureRoutes) {
      const source = readRepoFile(path);
      expect(source, `${label}: robots block must disable indexing`).toMatch(
        /robots:\s*{[\s\S]*index:\s*false[\s\S]*follow:\s*false/,
      );
      expect(source, `${label}: googleBot block must disable indexing`).toMatch(
        /googleBot:\s*{[\s\S]*index:\s*false[\s\S]*follow:\s*false/,
      );
    }
  });

  it("renders public boneyard capture routes in snapshot mode (AL-2676: donor capture route removed)", () => {
    const captureRoutes = [
      "apps/admin/app/(auth)/boneyard/contributions/page-client.tsx",
      "apps/missionary/app/boneyard/tasks/page-client.tsx",
    ];

    for (const path of captureRoutes) {
      const source = readRepoFile(path);

      expect(source, path).toContain("<BoneyardSkeleton");
      expect(
        source,
        `${path}: capture route must expose fixture content`,
      ).toMatch(/loading=\{false\}/);
      expect(
        source,
        `${path}: capture route must not render an empty shell`,
      ).not.toMatch(/loading=\{true\}/);
    }
  });
});
