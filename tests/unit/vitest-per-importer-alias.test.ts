import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import { createViteServer } from "vitest/node";

import { isString } from "./helpers/workflow-values";
import {
  discoverAtAliasWorkspaces,
  findWorkspaceForImporter,
  perImporterAtAlias,
} from "../../vitest.per-importer-alias";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

const tempDirs: string[] = [];

type FixtureConfig =
  | string
  | {
      compilerOptions: { paths?: { "@/*": string[] }; strict?: boolean };
    };

function makeFixtureRoot(
  workspaces: Record<`${"apps" | "packages"}/${string}`, FixtureConfig>,
): string {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "at-alias-"));
  tempDirs.push(fixtureRoot);

  for (const [workspacePath, tsconfig] of Object.entries(workspaces)) {
    const workspaceDir = path.join(fixtureRoot, workspacePath);
    fs.mkdirSync(workspaceDir, { recursive: true });

    const content = isString(tsconfig) ? tsconfig : JSON.stringify(tsconfig);

    fs.writeFileSync(path.join(workspaceDir, "tsconfig.json"), content);
  }

  return fixtureRoot;
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("discoverAtAliasWorkspaces", () => {
  it("discovers strict JSON aliases in a fresh process without loading the compiler", () => {
    const fixtureRoot = makeFixtureRoot({
      "apps/site": { compilerOptions: { paths: { "@/*": ["./src/*"] } } },
    });

    const result = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
          import { createRequire } from "node:module";
          import { discoverAtAliasWorkspaces } from "./vitest.per-importer-alias.mts";
          const require = createRequire(import.meta.url);
          const aliases = discoverAtAliasWorkspaces(process.argv[1]);
          console.log(aliases.length, Boolean(require.cache[require.resolve("typescript")]));
        `,
        fixtureRoot,
      ],
      { cwd: repoRoot, encoding: "utf-8" },
    );

    expect(result.trim()).toBe("1 false");
  });

  it("discovers every repo workspace whose tsconfig maps @/*", () => {
    const roots = discoverAtAliasWorkspaces(repoRoot).map((workspace) =>
      path.relative(repoRoot, workspace.workspaceRoot).replaceAll("\\", "/"),
    );

    expect(roots).toEqual(
      expect.arrayContaining([
        "apps/admin",
        "apps/donor",
        "apps/missionary",
        "packages/missionary",
        "packages/ui",
      ]),
    );
  });

  it("maps the repo convention @/* -> ./* onto the workspace root", () => {
    const workspaces = discoverAtAliasWorkspaces(repoRoot);

    const ui = workspaces.find((workspace) =>
      workspace.workspaceRoot.endsWith(path.join("packages", "ui")),
    );

    expect(ui).toBeDefined();
    expect(ui?.aliasBaseDir).toBe(ui?.workspaceRoot);
  });

  it("honors a non-root paths target such as ./src/*", () => {
    const fixtureRoot = makeFixtureRoot({
      "apps/site": {
        compilerOptions: { paths: { "@/*": ["./src/*"] } },
      },
    });

    const workspaces = discoverAtAliasWorkspaces(fixtureRoot);

    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]?.aliasBaseDir).toBe(
      path.join(fixtureRoot, "apps", "site", "src"),
    );
  });

  it("skips workspaces without an @/* mapping and tolerates JSONC without it", () => {
    const fixtureRoot = makeFixtureRoot({
      "apps/plain": { compilerOptions: { strict: true } },
      "packages/jsonc": '{\n  // no alias here\n  "compilerOptions": {}\n}',
    });

    expect(discoverAtAliasWorkspaces(fixtureRoot)).toEqual([]);
  });

  it("reads @/* out of a JSONC tsconfig with comments and trailing commas", () => {
    const fixtureRoot = makeFixtureRoot({
      "apps/jsonc": [
        "{",
        "  // tsconfig.json is JSONC, not strict JSON",
        "  /* the alias below must still be discovered */",
        '  "compilerOptions": { "paths": { "@/*": ["./src/*"] } },',
        "}",
      ].join("\n"),
    });

    const workspaces = discoverAtAliasWorkspaces(fixtureRoot);

    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]?.aliasBaseDir).toBe(
      path.join(fixtureRoot, "apps", "jsonc", "src"),
    );
  });

  it.each(['[{"compilerOptions":{"paths":{"@/*":["./*"]}}}]', '"@/*"'])(
    "preserves the compiler diagnostic for a non-object root %s",
    (config) => {
      const fixtureRoot = makeFixtureRoot({ "apps/broken": config });

      expect(() => discoverAtAliasWorkspaces(fixtureRoot)).toThrow(
        /Cannot parse .*root value .* must be an object/,
      );
    },
  );

  it("fails loudly when a tsconfig declaring @/* cannot be parsed", () => {
    const fixtureRoot = makeFixtureRoot({
      "apps/broken": '{ "compilerOptions": { "paths": { "@/*": ["./*"] }',
    });

    expect(() => discoverAtAliasWorkspaces(fixtureRoot)).toThrow(
      /Cannot parse .*apps[\\/]broken[\\/]tsconfig\.json/,
    );
  });
});

describe("findWorkspaceForImporter", () => {
  const outer = {
    workspaceRoot: path.join(repoRoot, "packages", "ui"),
    aliasBaseDir: path.join(repoRoot, "packages", "ui"),
  };

  const nested = {
    workspaceRoot: path.join(repoRoot, "packages", "ui", "nested"),
    aliasBaseDir: path.join(repoRoot, "packages", "ui", "nested"),
  };

  it("matches the workspace containing the importer", () => {
    const importer = path.join(outer.workspaceRoot, "lib", "utils.ts");

    expect(findWorkspaceForImporter([outer], importer)).toBe(outer);
  });

  it("prefers the most specific workspace when roots nest", () => {
    const importer = path.join(nested.workspaceRoot, "button.tsx");

    expect(findWorkspaceForImporter([outer, nested], importer)).toBe(nested);
    expect(findWorkspaceForImporter([nested, outer], importer)).toBe(nested);
  });

  it("ignores importer query strings", () => {
    const importer = `${path.join(outer.workspaceRoot, "lib", "utils.ts")}?v=123`;

    expect(findWorkspaceForImporter([outer], importer)).toBe(outer);
  });

  it("returns undefined for files outside every workspace", () => {
    const importer = path.join(repoRoot, "tests", "unit", "some.test.ts");

    expect(findWorkspaceForImporter([outer], importer)).toBeUndefined();
  });
});

describe("perImporterAtAlias resolveId", () => {
  const uiImporter = path.join(repoRoot, "packages", "ui", "lib", "button.tsx");
  const outsideImporter = path.join(repoRoot, "tests", "unit", "some.test.ts");

  async function callResolveId(
    source: string,
    importer: string | undefined,
    innerResolve: (target: string) => { id: string } | null,
  ) {
    const requestedTargets: string[] = [];

    const hook = perImporterAtAlias(repoRoot).resolveId;

    if (!hook || "handler" in hook) {
      throw new TypeError("Expected an alias resolver function");
    }

    const probe = "virtual:per-importer-alias-test";

    const server = await createViteServer({
      configFile: false,
      root: repoRoot,
      server: { middlewareMode: true, watch: null, ws: false },
      optimizeDeps: { noDiscovery: true, include: [] },
      plugins: [
        {
          name: "exercise-alias-hook",
          enforce: "pre",
          async resolveId(id, _importer, options) {
            if (id !== probe) {
              return null;
            }

            return await hook.call(this, source, importer, options);
          },
        },
        {
          name: "record-inner-resolve",
          enforce: "pre",
          resolveId(target, from) {
            if (target === probe || from !== importer) {
              return null;
            }

            requestedTargets.push(target);

            return innerResolve(target);
          },
        },
      ],
    });

    try {
      const result =
        await server.environments.ssr.pluginContainer.resolveId(probe);

      return { result, requestedTargets };
    } finally {
      await server.close();
    }
  }

  const resolveToTarget = (target: string) => ({ id: target });

  it("leaves non-@/ specifiers and importer-less requests alone", async () => {
    const relative = await callResolveId(
      "./utils",
      uiImporter,
      resolveToTarget,
    );

    const noImporter = await callResolveId(
      "@/lib/utils",
      undefined,
      resolveToTarget,
    );

    expect(relative.result).toBeNull();
    expect(noImporter.result).toBeNull();
    expect(relative.requestedTargets).toEqual([]);
    expect(noImporter.requestedTargets).toEqual([]);
  });

  it("resolves @/ against the importing file's own workspace", async () => {
    const { result, requestedTargets } = await callResolveId(
      "@/lib/utils",
      uiImporter,
      resolveToTarget,
    );

    const expectedTarget = path.join(
      repoRoot,
      "packages",
      "ui",
      "lib",
      "utils",
    );

    expect(requestedTargets).toEqual([expectedTarget]);
    expect(result).toEqual({ id: expectedTarget });
  });

  it("declines importers outside every @/-mapped workspace", async () => {
    const { result, requestedTargets } = await callResolveId(
      "@/lib/utils",
      outsideImporter,
      resolveToTarget,
    );

    expect(result).toBeNull();
    expect(requestedTargets).toEqual([]);
  });

  it("declines rather than inventing a path when the target does not resolve", async () => {
    const { result } = await callResolveId(
      "@/lib/missing",
      uiImporter,
      () => null,
    );

    // Returning the joined path here would defer the failure to module load and
    // hide the `@/...` specifier that actually needs fixing.
    expect(result).toBeNull();
  });
});
