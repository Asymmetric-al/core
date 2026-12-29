import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  checkModuleMockInventory,
  classifySpecifier,
  collectModuleMocks,
  moduleMockLinkFailure,
  moduleMockPolicyFailure,
  moduleMockPolicyOffenders,
  readTrackedListing,
  scannedTestFiles,
  trackedTestFiles,
  workspacePackageNames,
} from "../../../scripts/verify/module-mock-inventory.mts";

const gitEnvironment = {
  NODE_ENV: process.env.NODE_ENV,
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  ),
};

function gitTree(
  files: Record<string, string>,
  links: Record<string, string> = {},
) {
  const root = mkdtempSync(path.join(tmpdir(), "module-mock-git-"));

  try {
    for (const [file, source] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), source);
    }

    for (const [link, target] of Object.entries(links)) {
      mkdirSync(path.dirname(path.join(root, link)), { recursive: true });
      symlinkSync(target, path.join(root, link));
    }

    execFileSync("git", ["init", "-q"], {
      cwd: root,
      env: gitEnvironment,
      stdio: "ignore",
    });
    execFileSync(
      "git",
      ["add", "--force", "--", ...Object.keys(files), ...Object.keys(links)],
      {
        cwd: root,
        env: gitEnvironment,
        stdio: "ignore",
      },
    );
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }

  return root;
}

function runPolicy(
  files: Record<string, string>,
  links: Record<string, string> = {},
) {
  const script = "scripts/verify/module-mock-inventory.mts";

  const root = gitTree(
    {
      "package.json": JSON.stringify({ workspaces: [] }),
      [script]: readFileSync(script, "utf-8"),
      "scripts/lib/format-source.mts": readFileSync(
        "scripts/lib/format-source.mts",
        "utf-8",
      ),
      "scripts/lib/invoked-directly.mjs": readFileSync(
        "scripts/lib/invoked-directly.mjs",
        "utf-8",
      ),
      ...files,
    },
    links,
  );

  const modules = path.join(root, "node_modules");

  try {
    symlinkSync(path.resolve("node_modules"), modules, "junction");

    return spawnSync(process.execPath, [script, "--policy"], {
      cwd: root,
      encoding: "utf-8",
      env: gitEnvironment,
    });
  } finally {
    rmSync(modules, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
}

function scan(
  files: Record<string, string>,
  select: (names: string[]) => string[] = (names) => names.sort(),
) {
  const root = mkdtempSync(path.join(tmpdir(), "module-mock-inventory-"));

  try {
    for (const [file, source] of Object.entries(files)) {
      const target = path.join(root, file);

      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, source);
    }

    return collectModuleMocks(root, select(Object.keys(files)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("MK-1 module mock inventory", () => {
  it("classifies core-internal, external-boundary, and dynamic specifiers", () => {
    expect(classifySpecifier("./helper")).toBe("core-internal");
    expect(classifySpecifier("../lib/auth")).toBe("core-internal");
    expect(classifySpecifier("@/lib/client")).toBe("core-internal");
    expect(classifySpecifier("@asym/api/admin")).toBe("core-internal");
    expect(classifySpecifier("@payload-config")).toBe("core-internal");
    expect(classifySpecifier("@supabase/ssr")).toBe("external-boundary");
    expect(classifySpecifier("next/navigation")).toBe("external-boundary");
    expect(classifySpecifier("node:fs")).toBe("external-boundary");
    expect(classifySpecifier("sonner")).toBe("external-boundary");
    expect(
      classifySpecifier("../../../../packages/ui/node_modules/recharts"),
    ).toBe("external-boundary");
    expect(classifySpecifier(null)).toBe("dynamic");
  });

  it("classifies a path through node_modules by the package after its last node_modules", () => {
    expect(
      classifySpecifier(
        "../../apps/admin/node_modules/@asym/api/shared/http-errors",
      ),
    ).toBe("core-internal");
    expect(classifySpecifier("node_modules/@asym/ui/components/button")).toBe(
      "core-internal",
    );
    expect(
      classifySpecifier(
        "../node_modules/@payloadcms/ui/node_modules/@asym/lib/format",
      ),
    ).toBe("core-internal");
    expect(
      classifySpecifier("../node_modules/@asym/ui/node_modules/recharts"),
    ).toBe("external-boundary");
    expect(
      classifySpecifier(
        "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
      ),
    ).toBe("external-boundary");
  });

  it("classifies a root-relative, absolute or lower-case file: URL path as Core-owned unless it reaches an external package through node_modules", () => {
    expect(classifySpecifier("/packages/api/src/shared/http-errors.ts")).toBe(
      "core-internal",
    );
    expect(classifySpecifier("C:/repo/packages/api/src/x.ts")).toBe(
      "core-internal",
    );
    expect(classifySpecifier(String.raw`C:\repo\packages\api\src\x.ts`)).toBe(
      "core-internal",
    );
    expect(
      classifySpecifier(String.raw`\\server\share\repo\packages\api\x.ts`),
    ).toBe("core-internal");
    expect(classifySpecifier("file:///repo/packages/api/src/x.ts")).toBe(
      "core-internal",
    );
    expect(
      classifySpecifier("/repo/node_modules/@asym/api/shared/http-errors"),
    ).toBe("core-internal");
    expect(
      classifySpecifier(String.raw`C:\repo\node_modules\@asym\api\x.ts`),
    ).toBe("core-internal");
    expect(
      classifySpecifier("file:///repo/node_modules/%40asym/api/x.js"),
    ).toBe("core-internal");
    expect(
      classifySpecifier("/repo/node_modules/@payloadcms/ui/dist/index.js"),
    ).toBe("external-boundary");
    expect(
      classifySpecifier(String.raw`C:\repo\node_modules\recharts\index.js`),
    ).toBe("external-boundary");
    expect(classifySpecifier("file:///repo/node_modules/recharts/x.js")).toBe(
      "external-boundary",
    );
  });

  it("resolves . and .. in a path before it looks for node_modules", () => {
    expect(
      classifySpecifier(
        "../../../node_modules/next/../../packages/api/src/shared/http-errors",
      ),
    ).toBe("core-internal");
    expect(
      classifySpecifier(
        "../../../node_modules/../packages/api/src/shared/http-errors.ts",
      ),
    ).toBe("core-internal");
    expect(
      classifySpecifier("/repo/node_modules/next/../../packages/api/src/x.ts"),
    ).toBe("core-internal");
    expect(
      classifySpecifier(
        String.raw`C:\repo\node_modules\next\..\..\packages\api\src\x.ts`,
      ),
    ).toBe("core-internal");
    expect(
      classifySpecifier(
        "file:///repo/node_modules/next/%2E%2E/%2E%2E/packages/api/src/x.ts",
      ),
    ).toBe("core-internal");
    expect(
      classifySpecifier(
        "../node_modules/@asym/ui/node_modules/recharts/../../dist/chart.js",
      ),
    ).toBe("core-internal");
    expect(classifySpecifier("lodash/../../packages/api/src/x")).toBe(
      "core-internal",
    );
    expect(
      classifySpecifier("../../../../packages/ui/node_modules/recharts"),
    ).toBe("external-boundary");
    expect(
      classifySpecifier("/repo/node_modules/recharts/./dist/index.js"),
    ).toBe("external-boundary");
    expect(
      classifySpecifier(
        "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
      ),
    ).toBe("external-boundary");
  });

  it("drops a query or a fragment before it classifies a specifier", () => {
    expect(
      classifySpecifier(
        "../../../packages/api/src/shared/http-errors.ts?x=/node_modules/next",
      ),
    ).toBe("core-internal");
    expect(
      classifySpecifier(
        "../../../packages/api/src/shared/http-errors.ts#/node_modules/next",
      ),
    ).toBe("core-internal");
    expect(
      classifySpecifier("@asym/api/shared/http-errors?x=/node_modules/next"),
    ).toBe("core-internal");
    expect(classifySpecifier("next/headers?x=1")).toBe("external-boundary");
    expect(
      classifySpecifier(
        "file:///repo/packages/api/src/x.ts?x=/node_modules/next",
      ),
    ).toBe("core-internal");
    expect(
      classifySpecifier("file:///repo/node_modules/recharts/x.js?x=/packages"),
    ).toBe("external-boundary");
  });

  it("reads a bare name that starts with a dot as a package name", () => {
    expect(classifySpecifier(".prisma/client")).toBe("external-boundary");
    expect(classifySpecifier(".")).toBe("core-internal");
    expect(classifySpecifier("..")).toBe("core-internal");
    expect(classifySpecifier("./")).toBe("core-internal");
    expect(classifySpecifier(String.raw`..\lib\auth`)).toBe("core-internal");
  });

  it("classifies a workspace package outside the @asym scope as Core-owned", () => {
    const packages = ["give-hope-tools"];

    expect(
      classifySpecifier("../node_modules/give-hope-tools/index.js", packages),
    ).toBe("core-internal");
    expect(classifySpecifier("give-hope-tools", packages)).toBe(
      "core-internal",
    );
    expect(classifySpecifier("give-hope-tools/lib/run", packages)).toBe(
      "core-internal",
    );
    expect(
      classifySpecifier("../node_modules/give-hope-toolset/index.js", packages),
    ).toBe("external-boundary");
    expect(classifySpecifier("give-hope-toolset", packages)).toBe(
      "external-boundary",
    );
  });

  it("reads the workspace package names from the workspaces' manifests", () => {
    const root = mkdtempSync(path.join(tmpdir(), "module-mock-workspaces-"));

    const write = (file: string, contents: string) => {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), contents);
    };

    try {
      write(
        "package.json",
        JSON.stringify({ name: "root", workspaces: ["apps/*", "tooling/one"] }),
      );
      write("apps/a/package.json", JSON.stringify({ name: "@asym/a" }));
      write("apps/b/package.json", JSON.stringify({ name: "plain-name" }));
      write("apps/README.md", "# Apps\n");
      mkdirSync(path.join(root, "apps/no-manifest"));
      write("tooling/one/package.json", JSON.stringify({ name: "@asym/one" }));

      expect(workspacePackageNames(root)).toEqual([
        "@asym/a",
        "@asym/one",
        "plain-name",
      ]);

      write(
        "package.json",
        JSON.stringify({ workspaces: { packages: ["apps/*"] } }),
      );
      expect(() => workspacePackageNames(root)).toThrow(/workspaces/);

      write("package.json", JSON.stringify({ workspaces: ["apps/**"] }));
      expect(() => workspacePackageNames(root)).toThrow(/apps\/\*\*/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    expect(workspacePackageNames(path.resolve("."))).toEqual(
      expect.arrayContaining(["@asym/api", "@asym/missionary-app"]),
    );
  });

  it("collects module mocks and namespace spies sorted deterministically", () => {
    const report = scan({
      "tests/unit/sample.test.ts": `
        import * as internalMod from "../../packages/api/src/foo";
        import { vi } from "vitest";

        vi.mock("next/navigation", () => ({}));
        vi.mock(import("node:child_process"), () => ({}));
        vi.mock("@asym/auth/context", () => ({}));
        vi.mock(import("./typed-helper"), () => ({}));
        vi.doMock("./local-helper", () => ({}));
        const target = "./dynamic-target";
        vi.mock(target, () => ({}));
        vi.spyOn(internalMod, "run");
        const dynamicMod = await import("./lazy-module");
        vi.spyOn(dynamicMod, "load");
        vi.spyOn(console, "error");
      `,
    });

    expect(report.summary).toMatchObject({
      total: 8,
      moduleMocks: 6,
      namespaceSpies: 2,
      byCategory: {
        "core-internal": 5,
        "external-boundary": 2,
        dynamic: 1,
      },
    });
    expect(report.entries).toMatchObject([
      {
        file: "tests/unit/sample.test.ts",
        kind: "module-mock",
        method: "vi.mock",
        specifier: "next/navigation",
        category: "external-boundary",
      },
      {
        file: "tests/unit/sample.test.ts",
        kind: "module-mock",
        method: "vi.mock",
        specifier: "node:child_process",
        category: "external-boundary",
      },
      {
        file: "tests/unit/sample.test.ts",
        kind: "module-mock",
        method: "vi.mock",
        specifier: "@asym/auth/context",
        category: "core-internal",
      },
      {
        file: "tests/unit/sample.test.ts",
        kind: "module-mock",
        method: "vi.mock",
        specifier: "./typed-helper",
        category: "core-internal",
      },
      {
        file: "tests/unit/sample.test.ts",
        kind: "module-mock",
        method: "vi.doMock",
        specifier: "./local-helper",
        category: "core-internal",
      },
      {
        file: "tests/unit/sample.test.ts",
        kind: "module-mock",
        method: "vi.mock",
        specifier: "<dynamic>",
        category: "dynamic",
      },
      {
        file: "tests/unit/sample.test.ts",
        kind: "namespace-spy",
        method: "vi.spyOn",
        specifier: "../../packages/api/src/foo",
        category: "core-internal",
      },
      {
        file: "tests/unit/sample.test.ts",
        kind: "namespace-spy",
        method: "vi.spyOn",
        specifier: "./lazy-module",
        category: "core-internal",
      },
    ]);
  });

  it("finds each method in isolation and ignores unrelated files and mentions", () => {
    const report = scan({
      "tests/a.ts": `export const value = 1;`,
      "tests/b.ts": `vi.mock("next/headers");`,
      "tests/c.ts": `new (vitest.doMock)("./local");`,
      "tests/d.ts": `jest.unstable_mockModule(target);`,
      "tests/e.ts": `import * as fs from "node:fs"; vi?.spyOn(fs, "stat");`,
      "tests/f.ts": `const example = 'vi.mock("./local")';`,
    });

    expect(report.entries).toMatchObject([
      { file: "tests/b.ts", method: "vi.mock", specifier: "next/headers" },
      { file: "tests/c.ts", method: "vitest.doMock", specifier: "./local" },
      {
        file: "tests/d.ts",
        method: "jest.unstable_mockModule",
        specifier: "<dynamic>",
      },
      { file: "tests/e.ts", method: "vi.spyOn", specifier: "node:fs" },
    ]);
  });

  it("reports escaped receivers and methods without a literal method spelling", () => {
    const report = scan({
      "tests/a.ts": String.raw`v\u{69}.do\u{4d}ock("./local");`,
      "tests/b.ts": String.raw`j\u0065st.unstable_m\u{6f}ckModule(target);`,
    });

    expect(moduleMockPolicyOffenders(report)).toMatchObject([
      { method: "vi.doMock", category: "core-internal" },
      { method: "jest.unstable_mockModule", category: "dynamic" },
    ]);
  });

  it("propagates a read failure after a file with no candidate methods", () => {
    expect(() =>
      scan({ "tests/a.ts": `export {};` }, (files) => [
        ...files,
        "tests/missing.ts",
      ]),
    ).toThrow(/ENOENT/);
  });

  it("rejects drift between collected inventory and recorded JSON", () => {
    const report = scan({
      "tests/unit/a.test.ts": `import { vi } from "vitest"; vi.mock("sonner");`,
    });

    const recorded = JSON.stringify(report);
    const altered = { ...report, entries: [] };

    expect(() => checkModuleMockInventory(report, recorded)).not.toThrow();
    expect(() => checkModuleMockInventory(altered, recorded)).toThrow(
      /module mock inventory/i,
    );
  });

  it("commits a valid inventory record with zero namespace spies", () => {
    const raw = readFileSync(
      path.resolve("tooling/quality/module-mock-inventory.json"),
      "utf-8",
    );

    const parsed = z
      .object({
        summary: z.object({
          total: z.number(),
          moduleMocks: z.number(),
          namespaceSpies: z.number(),
        }),
        entries: z.array(z.unknown()),
      })
      .parse(JSON.parse(raw));

    expect(parsed.summary.namespaceSpies).toBe(0);
    expect(parsed.summary.total).toBe(parsed.summary.moduleMocks);
    expect(parsed.entries).toHaveLength(parsed.summary.total);
  });
});

describe("design L6 module mock policy", () => {
  it("names every mock of a Core-owned module as an offender", () => {
    const offenders = moduleMockPolicyOffenders(
      scan({
        "tests/unit/core.test.ts": [
          `import { vi } from "vitest";`,
          `vi.mock("@asym/api/shared/http-errors");`,
          `vi.mock("./helper", () => ({}));`,
          `vi.doMock("../lib/auth", () => ({}));`,
          `vi.mock(import("@/lib/client"), () => ({}));`,
          `vi.mock("@payload-config", () => ({}));`,
          `vi.mock("../../apps/admin/node_modules/@asym/api/shared/http-errors");`,
        ].join("\n"),
      }),
    );

    expect(
      offenders.map(({ line, method, specifier, category }) => ({
        line,
        method,
        specifier,
        category,
      })),
    ).toEqual([
      {
        line: 2,
        method: "vi.mock",
        specifier: "@asym/api/shared/http-errors",
        category: "core-internal",
      },
      {
        line: 3,
        method: "vi.mock",
        specifier: "./helper",
        category: "core-internal",
      },
      {
        line: 4,
        method: "vi.doMock",
        specifier: "../lib/auth",
        category: "core-internal",
      },
      {
        line: 5,
        method: "vi.mock",
        specifier: "@/lib/client",
        category: "core-internal",
      },
      {
        line: 6,
        method: "vi.mock",
        specifier: "@payload-config",
        category: "core-internal",
      },
      {
        line: 7,
        method: "vi.mock",
        specifier: "../../apps/admin/node_modules/@asym/api/shared/http-errors",
        category: "core-internal",
      },
    ]);
  });

  it("names a mock whose target cannot be read as an offender", () => {
    const offenders = moduleMockPolicyOffenders(
      scan({
        "tests/unit/dynamic.test.ts": [
          `import { vi } from "vitest";`,
          `const target = "next/navigation";`,
          `vi.mock(target, () => ({}));`,
        ].join("\n"),
      }),
    );

    expect(offenders).toMatchObject([
      {
        line: 3,
        kind: "module-mock",
        specifier: "<dynamic>",
        category: "dynamic",
      },
    ]);
  });

  it("names a namespace spy as an offender even on an external module", () => {
    const offenders = moduleMockPolicyOffenders(
      scan({
        "tests/unit/spy.test.ts": [
          `import * as fs from "node:fs";`,
          `import { vi } from "vitest";`,
          `vi.spyOn(fs, "readFileSync");`,
        ].join("\n"),
      }),
    );

    expect(offenders).toMatchObject([
      {
        line: 3,
        kind: "namespace-spy",
        method: "vi.spyOn",
        specifier: "node:fs",
        category: "external-boundary",
      },
    ]);
  });

  it("reads the vitest export as it reads vi", () => {
    const offenders = moduleMockPolicyOffenders(
      scan({
        "tests/setup/vitest-export.ts": [
          `import * as fs from "node:fs";`,
          `import { vitest } from "vitest";`,
          `vitest.mock("@asym/api/shared/http-errors");`,
          `vitest.doMock("@asym/api/admin");`,
          `vitest.unstable_mockModule("@asym/auth/context");`,
          `vitest.spyOn(fs, "readFileSync");`,
          `vitest.mock("next/headers");`,
        ].join("\n"),
      }),
    );

    expect(offenders).toMatchObject([
      {
        line: 3,
        kind: "module-mock",
        method: "vitest.mock",
        specifier: "@asym/api/shared/http-errors",
        category: "core-internal",
      },
      {
        line: 4,
        kind: "module-mock",
        method: "vitest.doMock",
        specifier: "@asym/api/admin",
        category: "core-internal",
      },
      {
        line: 5,
        kind: "module-mock",
        method: "vitest.unstable_mockModule",
        specifier: "@asym/auth/context",
        category: "core-internal",
      },
      {
        line: 6,
        kind: "namespace-spy",
        method: "vitest.spyOn",
        specifier: "node:fs",
      },
    ]);
    expect(offenders).toHaveLength(4);
  });

  it("reads a mock or a spy whose callee is wrapped in parentheses, a non-null assertion, a type assertion or satisfies", () => {
    const offenders = moduleMockPolicyOffenders(
      scan({
        "tests/unit/wrapped.test.ts": [
          `import * as fs from "node:fs";`,
          `import { vi } from "vitest";`,
          `vi.mock!("@asym/api/shared/http-errors", () => ({}));`,
          `(vi.mock satisfies typeof vi.mock)("@asym/api/admin", () => ({}));`,
          `(vi.doMock as typeof vi.doMock)("@asym/auth/context", () => ({}));`,
          `(<typeof vi.mock>vi.mock)("./helper", () => ({}));`,
          `vi.spyOn!(fs, "readFileSync");`,
          `(vi.spyOn as typeof vi.spyOn)(fs, "existsSync");`,
          `vi?.mock("../lib/auth");`,
          `vi.mock?.("@/lib/client");`,
        ].join("\n"),
        "tests/unit/wrapped.test.js": [
          `import { vi } from "vitest";`,
          `(vi.mock)("@asym/api/admin");`,
        ].join("\n"),
      }),
    );

    expect(
      offenders.map(({ file, line, kind, method, specifier }) => ({
        file,
        line,
        kind,
        method,
        specifier,
      })),
    ).toEqual([
      {
        file: "tests/unit/wrapped.test.js",
        line: 2,
        kind: "module-mock",
        method: "vi.mock",
        specifier: "@asym/api/admin",
      },
      {
        file: "tests/unit/wrapped.test.ts",
        line: 3,
        kind: "module-mock",
        method: "vi.mock",
        specifier: "@asym/api/shared/http-errors",
      },
      {
        file: "tests/unit/wrapped.test.ts",
        line: 4,
        kind: "module-mock",
        method: "vi.mock",
        specifier: "@asym/api/admin",
      },
      {
        file: "tests/unit/wrapped.test.ts",
        line: 5,
        kind: "module-mock",
        method: "vi.doMock",
        specifier: "@asym/auth/context",
      },
      {
        file: "tests/unit/wrapped.test.ts",
        line: 6,
        kind: "module-mock",
        method: "vi.mock",
        specifier: "./helper",
      },
      {
        file: "tests/unit/wrapped.test.ts",
        line: 7,
        kind: "namespace-spy",
        method: "vi.spyOn",
        specifier: "node:fs",
      },
      {
        file: "tests/unit/wrapped.test.ts",
        line: 8,
        kind: "namespace-spy",
        method: "vi.spyOn",
        specifier: "node:fs",
      },
      {
        file: "tests/unit/wrapped.test.ts",
        line: 9,
        kind: "module-mock",
        method: "vi.mock",
        specifier: "../lib/auth",
      },
      {
        file: "tests/unit/wrapped.test.ts",
        line: 10,
        kind: "module-mock",
        method: "vi.mock",
        specifier: "@/lib/client",
      },
    ]);
  });

  it("reads a mock or a spy whose callee is an instantiation expression as the plain call", () => {
    const offenders = moduleMockPolicyOffenders(
      scan({
        "tests/unit/instantiated.test.ts": [
          `import * as fs from "node:fs";`,
          `import { vi } from "vitest";`,
          `(vi.mock<typeof import("@asym/api/admin")>)("@asym/api/admin", () => ({}));`,
          `(vi.spyOn<typeof fs, "readFileSync">)(fs, "readFileSync");`,
          `vi.mock<typeof import("@asym/auth/context")>("@asym/auth/context");`,
        ].join("\n"),
      }),
    );

    expect(
      offenders.map(({ line, kind, method, specifier, category }) => ({
        line,
        kind,
        method,
        specifier,
        category,
      })),
    ).toEqual([
      {
        line: 3,
        kind: "module-mock",
        method: "vi.mock",
        specifier: "@asym/api/admin",
        category: "core-internal",
      },
      {
        line: 4,
        kind: "namespace-spy",
        method: "vi.spyOn",
        specifier: "node:fs",
        category: "external-boundary",
      },
      {
        line: 5,
        kind: "module-mock",
        method: "vi.mock",
        specifier: "@asym/auth/context",
        category: "core-internal",
      },
    ]);
  });

  it("reads a mock or a spy written with new exactly as the call", () => {
    const inventory = scan({
      "tests/unit/constructed.test.ts": [
        `import * as fs from "node:fs";`,
        `import { jest } from "@jest/globals";`,
        `import { vi, vitest } from "vitest";`,
        `const errors = await import("@asym/api/shared/http-errors");`,
        `new vi.spyOn(fs, "readFileSync");`,
        `new vi.spyOn(errors, "toErrorResponse");`,
        `new vitest.spyOn(fs, "existsSync");`,
        `new jest.spyOn(errors, "toErrorResponse");`,
        `new vi.mock("@asym/api/shared/http-errors", () => ({}));`,
        `new vitest.doMock("@asym/api/admin", () => ({}));`,
        `new jest.unstable_mockModule("@asym/auth/context", () => ({}));`,
        `new (vi.spyOn as typeof vi.spyOn)(fs, "readFileSync");`,
        `new vi.spyOn!(errors, "toErrorResponse");`,
        `new (vi.mock satisfies typeof vi.mock)("./helper", () => ({}));`,
        `new (<typeof vi.doMock>vi.doMock)("../lib/auth", () => ({}));`,
        `new (vi.spyOn<typeof fs, "readFileSync">)(fs, "readFileSync");`,
        `new (vi as typeof vi).spyOn((fs as typeof fs), "existsSync");`,
        `new vi.mock(import("@/lib/client"), () => ({}));`,
        `new vi.spyOn(console, "error");`,
        `new vi.mock("next/headers");`,
      ].join("\n"),
      "tests/unit/scripts/helper.mjs": [
        `import * as errors from "@asym/api/shared/http-errors";`,
        `import { vi } from "vitest";`,
        `export const spy = new vi.spyOn(errors, "toErrorResponse");`,
      ].join("\n"),
    });

    expect(
      inventory.entries.map(
        ({ file, line, kind, method, specifier, category }) => ({
          file,
          line,
          kind,
          method,
          specifier,
          category,
        }),
      ),
    ).toEqual([
      ...[
        {
          line: 5,
          kind: "namespace-spy",
          method: "vi.spyOn",
          specifier: "node:fs",
          category: "external-boundary",
        },
        {
          line: 6,
          kind: "namespace-spy",
          method: "vi.spyOn",
          specifier: "@asym/api/shared/http-errors",
          category: "core-internal",
        },
        {
          line: 7,
          kind: "namespace-spy",
          method: "vitest.spyOn",
          specifier: "node:fs",
          category: "external-boundary",
        },
        {
          line: 8,
          kind: "namespace-spy",
          method: "jest.spyOn",
          specifier: "@asym/api/shared/http-errors",
          category: "core-internal",
        },
        {
          line: 9,
          kind: "module-mock",
          method: "vi.mock",
          specifier: "@asym/api/shared/http-errors",
          category: "core-internal",
        },
        {
          line: 10,
          kind: "module-mock",
          method: "vitest.doMock",
          specifier: "@asym/api/admin",
          category: "core-internal",
        },
        {
          line: 11,
          kind: "module-mock",
          method: "jest.unstable_mockModule",
          specifier: "@asym/auth/context",
          category: "core-internal",
        },
        {
          line: 12,
          kind: "namespace-spy",
          method: "vi.spyOn",
          specifier: "node:fs",
          category: "external-boundary",
        },
        {
          line: 13,
          kind: "namespace-spy",
          method: "vi.spyOn",
          specifier: "@asym/api/shared/http-errors",
          category: "core-internal",
        },
        {
          line: 14,
          kind: "module-mock",
          method: "vi.mock",
          specifier: "./helper",
          category: "core-internal",
        },
        {
          line: 15,
          kind: "module-mock",
          method: "vi.doMock",
          specifier: "../lib/auth",
          category: "core-internal",
        },
        {
          line: 16,
          kind: "namespace-spy",
          method: "vi.spyOn",
          specifier: "node:fs",
          category: "external-boundary",
        },
        {
          line: 17,
          kind: "namespace-spy",
          method: "vi.spyOn",
          specifier: "node:fs",
          category: "external-boundary",
        },
        {
          line: 18,
          kind: "module-mock",
          method: "vi.mock",
          specifier: "@/lib/client",
          category: "core-internal",
        },
        {
          line: 20,
          kind: "module-mock",
          method: "vi.mock",
          specifier: "next/headers",
          category: "external-boundary",
        },
      ].map((entry) => ({ file: "tests/unit/constructed.test.ts", ...entry })),
      {
        file: "tests/unit/scripts/helper.mjs",
        line: 3,
        kind: "namespace-spy",
        method: "vi.spyOn",
        specifier: "@asym/api/shared/http-errors",
        category: "core-internal",
      },
    ]);
    expect(
      moduleMockPolicyOffenders(inventory).map(({ file, line }) => [
        file,
        line,
      ]),
    ).toEqual([
      ...[5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].map((line) => [
        "tests/unit/constructed.test.ts",
        line,
      ]),
      ["tests/unit/scripts/helper.mjs", 3],
    ]);
  });

  it("reads a mock or a spy whose method name is written with an escaped letter in a file that holds no other mock text", () => {
    const offenders = moduleMockPolicyOffenders(
      scan({
        "tests/fixtures/skills/escaped-a.ts": [
          `import { vi } from "vitest";`,
          String.raw`vi.m\u006fck("@asym/api/shared/http-errors", () => ({}));`,
        ].join("\n"),
        "tests/fixtures/capability-registry/escaped-b.ts": [
          `import * as fs from "node:fs";`,
          `import { vi } from "vitest";`,
          String.raw`vi.sp\u0079On(fs, "readFileSync");`,
        ].join("\n"),
      }),
    );

    expect(
      offenders.map(({ file, line, kind, method, specifier, category }) => ({
        file,
        line,
        kind,
        method,
        specifier,
        category,
      })),
    ).toEqual([
      {
        file: "tests/fixtures/capability-registry/escaped-b.ts",
        line: 3,
        kind: "namespace-spy",
        method: "vi.spyOn",
        specifier: "node:fs",
        category: "external-boundary",
      },
      {
        file: "tests/fixtures/skills/escaped-a.ts",
        line: 2,
        kind: "module-mock",
        method: "vi.mock",
        specifier: "@asym/api/shared/http-errors",
        category: "core-internal",
      },
    ]);
  });

  it("binds a namespace through an awaited import inside parentheses or a type assertion as through await import", () => {
    const offenders = moduleMockPolicyOffenders(
      scan({
        "tests/unit/awaited.test.ts": [
          `import { vi } from "vitest";`,
          `const plain = await (import("next/headers"));`,
          `vi.spyOn(plain, "headers");`,
          `const asserted = await (import("@asym/api/admin") as Promise<typeof import("@asym/api/admin")>);`,
          `vi.spyOn(asserted, "run");`,
          `const outer = (await import("node:path"));`,
          `vi.spyOn(outer, "join");`,
        ].join("\n"),
      }),
    );

    expect(
      offenders.map(({ line, kind, method, specifier, category }) => ({
        line,
        kind,
        method,
        specifier,
        category,
      })),
    ).toEqual([
      {
        line: 3,
        kind: "namespace-spy",
        method: "vi.spyOn",
        specifier: "next/headers",
        category: "external-boundary",
      },
      {
        line: 5,
        kind: "namespace-spy",
        method: "vi.spyOn",
        specifier: "@asym/api/admin",
        category: "core-internal",
      },
      {
        line: 7,
        kind: "namespace-spy",
        method: "vi.spyOn",
        specifier: "node:path",
        category: "external-boundary",
      },
    ]);
  });

  it("does not take a local value for a namespace because another scope binds its name to one", () => {
    const inventory = scan({
      "tests/unit/sibling.test.ts": [
        `import { expect, it, vi } from "vitest";`,
        `it("reads a module namespace", async () => {`,
        `  const service = await import("node:fs");`,
        `  expect(service).toBeDefined();`,
        `});`,
        `it("spies on a local double", () => {`,
        `  const service = { run: () => 1 };`,
        `  vi.spyOn(service, "run");`,
        `});`,
      ].join("\n"),
      "tests/unit/shadow.test.ts": [
        `import * as fs from "node:fs";`,
        `import { it, vi } from "vitest";`,
        `it("spies on a local double named like the namespace", () => {`,
        `  const fs = { readFileSync: () => "" };`,
        `  vi.spyOn(fs, "readFileSync");`,
        `});`,
        `function watch(fs: { readFileSync: () => string }) {`,
        `  return vi.spyOn(fs, "readFileSync");`,
        `}`,
        `export { watch };`,
      ].join("\n"),
    });

    expect(inventory.entries).toEqual([]);
    expect(moduleMockPolicyOffenders(inventory)).toEqual([]);
  });

  it("names a spy on a namespace bound in its own or an enclosing scope, with that binding's module", () => {
    const offenders = moduleMockPolicyOffenders(
      scan({
        "tests/unit/scoped.test.ts": [
          `import * as fs from "node:fs";`,
          `import { describe, it, vi } from "vitest";`,
          `const shared = await import("@asym/api/shared/http-errors");`,
          `describe("enclosing scopes", () => {`,
          `  it("spies on the module namespace import", () => {`,
          `    vi.spyOn(fs, "readFileSync");`,
          `    vi.spyOn(shared, "toErrorResponse");`,
          `  });`,
          `  it("spies on a namespace read in the same scope", async () => {`,
          `    const mod = await import("node:path");`,
          `    vi.spyOn(mod, "join");`,
          `  });`,
          `  it("spies on another namespace under the same name", async () => {`,
          `    const mod = await import("@asym/api/admin");`,
          `    vi.spyOn(mod, "run");`,
          `  });`,
          `});`,
        ].join("\n"),
      }),
    );

    expect(offenders).toMatchObject([
      { line: 6, kind: "namespace-spy", specifier: "node:fs" },
      {
        line: 7,
        kind: "namespace-spy",
        specifier: "@asym/api/shared/http-errors",
        category: "core-internal",
      },
      {
        line: 11,
        kind: "namespace-spy",
        specifier: "node:path",
        category: "external-boundary",
      },
      {
        line: 15,
        kind: "namespace-spy",
        specifier: "@asym/api/admin",
        category: "core-internal",
      },
    ]);
    expect(offenders).toHaveLength(4);
  });

  it("accepts mocks of external boundaries only", () => {
    const inventory = scan({
      "tests/unit/external.test.ts": [
        `import { vi } from "vitest";`,
        `vi.mock("next/navigation", () => ({}));`,
        `vi.mock(import("node:child_process"), () => ({}));`,
        `vi.doMock("@supabase/ssr", () => ({}));`,
        `vi.mock("../../../../packages/ui/node_modules/recharts");`,
        `vi.spyOn(console, "error");`,
      ].join("\n"),
    });

    expect(inventory.summary.byCategory["external-boundary"]).toBe(4);
    expect(moduleMockPolicyOffenders(inventory)).toEqual([]);
  });

  it("prints one located line per offender, then what design L6 requires", () => {
    const lines = moduleMockPolicyFailure(
      moduleMockPolicyOffenders(
        scan({
          "tests/unit/probe.test.ts": [
            `import { vi } from "vitest";`,
            `vi.mock("next/headers");`,
            `vi.mock("@asym/api/shared/http-errors");`,
          ].join("\n"),
        }),
      ),
    );

    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(
      "tests/unit/probe.test.ts:3:1 vi.mock @asym/api/shared/http-errors core-internal",
    );
    expect(lines[1]).toMatch(/design L6/i);
    expect(lines[1]).toMatch(/external boundary/i);
  });

  it("prints a specifier or file name that holds a line break or a control character on one line", () => {
    const [scanned] = moduleMockPolicyOffenders(
      scan({
        "tests/unit/probe.test.ts": [
          `import { vi } from "vitest";`,
          String.raw`vi.mock("./x\n::error::forged\r\u2028\u0085\u001b[31m\\");`,
        ].join("\n"),
      }),
    );

    expect(scanned?.specifier).toBe(
      "./x\n::error::forged\r\u2028\u0085\u001B[31m\\",
    );

    const [line] = moduleMockPolicyFailure([
      {
        file: "tests/unit/a\nb.test.ts",
        line: 2,
        column: 1,
        workspace: "root",
        kind: "module-mock",
        method: "vi.mock",
        specifier: scanned?.specifier ?? "",
        category: "core-internal",
      },
    ]);

    expect(line).toBe(
      String.raw`tests/unit/a\nb.test.ts:2:1 vi.mock ./x\n::error::forged\r\u2028\u0085\u001b[31m\\ core-internal`,
    );
  });
});

describe("module mock discovery", () => {
  it("reads the setup files Vitest loads before every unit test", () => {
    expect(
      scannedTestFiles([
        "tests/unit/scripts/a.test.ts",
        "tests/setup/unit-env.ts",
        "tests/setup/tsc-diagnostics.ts",
        "packages/api/src/admin.ts",
        "docs/notes.md",
      ]),
    ).toEqual([
      "tests/setup/tsc-diagnostics.ts",
      "tests/setup/unit-env.ts",
      "tests/unit/scripts/a.test.ts",
    ]);

    const offenders = moduleMockPolicyOffenders(
      scan(
        {
          "tests/setup/unit-env.ts": [
            `import { vi } from "vitest";`,
            `vi.mock("@asym/api/shared/http-errors");`,
          ].join("\n"),
          "packages/api/src/admin.ts": [
            `import { vi } from "vitest";`,
            `vi.mock("@asym/api/admin");`,
          ].join("\n"),
        },
        scannedTestFiles,
      ),
    );

    expect(offenders).toMatchObject([
      {
        file: "tests/setup/unit-env.ts",
        line: 2,
        specifier: "@asym/api/shared/http-errors",
        category: "core-internal",
      },
    ]);
  });

  it("reads every JavaScript or TypeScript file under tests/, each app's and package's tests/ folder and any __mocks__ folder", () => {
    expect(
      scannedTestFiles([
        "tests/fixtures/expect-unused-admin-client.ts",
        "tests/fixtures/skills/sample/helper.mjs",
        "tests/fixtures/capability-registry/case.ts",
        "tests/fixtures/quality/test-rule-examples.json",
        "tests/mocks/server-only.ts",
        "tests/e2e/flow.spec.ts",
        "packages/api/tests/fixtures/rows.ts",
        "packages/auth/tests/fixtures/session.ts",
        "packages/auth/src/session.test.ts",
        "packages/database/tests/types.test.ts",
        "apps/admin/tests/helpers.ts",
        "__mocks__/sonner.ts",
        "packages/ui/src/__mocks__/chart.tsx",
        "packages/api/src/shared/http-errors.ts",
        "apps/admin/app/page.tsx",
        "scripts/verify/module-mock-inventory.mts",
      ]),
    ).toEqual([
      "__mocks__/sonner.ts",
      "apps/admin/tests/helpers.ts",
      "packages/api/tests/fixtures/rows.ts",
      "packages/auth/src/session.test.ts",
      "packages/auth/tests/fixtures/session.ts",
      "packages/database/tests/types.test.ts",
      "packages/ui/src/__mocks__/chart.tsx",
      "tests/e2e/flow.spec.ts",
      "tests/fixtures/capability-registry/case.ts",
      "tests/fixtures/expect-unused-admin-client.ts",
      "tests/fixtures/skills/sample/helper.mjs",
      "tests/mocks/server-only.ts",
    ]);

    const offenders = moduleMockPolicyOffenders(
      scan(
        {
          "tests/fixtures/helper.ts": [
            `import { vi } from "vitest";`,
            `vi.mock("@asym/api/shared/http-errors");`,
          ].join("\n"),
          "tests/fixtures/skills/helper.ts": [
            `import { vi } from "vitest";`,
            `vi.doMock("@asym/api/admin");`,
          ].join("\n"),
          "packages/api/src/admin.ts": [
            `import { vi } from "vitest";`,
            `vi.mock("@asym/api/admin");`,
          ].join("\n"),
        },
        scannedTestFiles,
      ),
    );

    expect(offenders).toMatchObject([
      {
        file: "tests/fixtures/helper.ts",
        line: 2,
        specifier: "@asym/api/shared/http-errors",
      },
      {
        file: "tests/fixtures/skills/helper.ts",
        line: 2,
        specifier: "@asym/api/admin",
      },
    ]);
    expect(offenders).toHaveLength(2);
  });

  it("keeps a name that holds a line break or a line or paragraph separator in each scanned tree", () => {
    const names = ["\n", "\r", "\u2028", "\u2029"].flatMap((lineBreak) => [
      `tests/unit/a${lineBreak}b.test.ts`,
      `tests/fixtures/a${lineBreak}b/helper.ts`,
      `apps/admin/tests/a${lineBreak}b.ts`,
      `packages/api/tests/a${lineBreak}b.ts`,
      `packages/auth/src/a${lineBreak}b.test.ts`,
      `__mocks__/a${lineBreak}b.ts`,
      `packages/u${lineBreak}i/src/__mocks__/chart.tsx`,
    ]);

    expect(scannedTestFiles(names)).toEqual([...names].sort());
  });

  it("lists the tracked files of those trees, a root __mocks__ folder included", () => {
    const root = gitTree({
      "__mocks__/sonner.ts": "export {};\n",
      "packages/ui/src/__mocks__/chart.tsx": "export {};\n",
      "tests/fixtures/helper.ts": "export {};\n",
      "packages/api/src/admin.ts": "export {};\n",
      "scripts/verify/check.mts": "export {};\n",
    });

    try {
      writeFileSync(
        path.join(root, "tests/fixtures/untracked.ts"),
        "export {};\n",
      );

      expect(trackedTestFiles(root)).toEqual([
        "__mocks__/sonner.ts",
        "packages/ui/src/__mocks__/chart.tsx",
        "tests/fixtures/helper.ts",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lists a tracked tree whose listing is larger than the default child process buffer", () => {
    const root = gitTree({ "tests/unit/a.test.ts": "export {};\n" });

    try {
      const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
        cwd: root,
        env: gitEnvironment,
        input: "",
        encoding: "utf-8",
      }).trim();

      const entries = Array.from(
        { length: 12_000 },
        (_, index) =>
          `100644 ${blob}\tpackages/big/docs/${"page".repeat(20)}-${index}.md\n`,
      ).join("");

      execFileSync("git", ["update-index", "--index-info"], {
        cwd: root,
        env: gitEnvironment,
        input: entries,
      });

      expect(trackedTestFiles(root)).toEqual(["tests/unit/a.test.ts"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("skips a tracked file that is gone from the working tree", () => {
    const root = gitTree({
      "tests/unit/a.test.ts": "export {};\n",
      "tests/unit/gone.test.ts": `import { vi } from "vitest";\nvi.mock("./target");\n`,
    });

    try {
      rmSync(path.join(root, "tests/unit/gone.test.ts"));

      expect(trackedTestFiles(root)).toEqual(["tests/unit/a.test.ts"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves no temporary folder of the git tree helper behind when its own setup fails", () => {
    const parent = tmpdir();
    const scratch = mkdtempSync(path.join(parent, "module-mock-scratch-"));

    try {
      vi.stubEnv("TMPDIR", scratch);
      vi.stubEnv("TEMP", scratch);
      vi.stubEnv("TMP", scratch);

      expect(() =>
        gitTree({
          "tests/unit/a.test.ts": "export {};\n",
          "tests/unit/a.test.ts/b.test.ts": "export {};\n",
        }),
      ).toThrow(/EEXIST/);
      expect(readdirSync(scratch)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();

      if (path.dirname(scratch) === parent) {
        rmSync(scratch, { recursive: true, force: true });
      }
    }
  });

  it("takes a tracked link or submodule from the index listing as an offender and never as a file to read", () => {
    const blob = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

    const { files, links } = readTrackedListing(
      [
        `100644 ${blob} 0\ttests/unit/a.test.ts`,
        `120000 ${blob} 0\ttests/unit/linked`,
        `120000 ${blob} 0\ttests/unit/x.test.ts`,
        `160000 ${blob} 0\tpackages/api/tests/vendor`,
        `120000 ${blob} 0\t__mocks__`,
        `120000 ${blob} 0\tpackages/ui/src/a\nb`,
        `100755 ${blob} 0\tpackages/api/tests/run.ts`,
        `100644 ${blob} 0\tpackages/api/src/admin.ts`,
        "",
      ].join("\0"),
    );

    expect(files).toEqual([
      "packages/api/tests/run.ts",
      "tests/unit/a.test.ts",
    ]);
    expect(links).toEqual([
      { file: "tests/unit/linked", kind: "link" },
      { file: "tests/unit/x.test.ts", kind: "link" },
      { file: "packages/api/tests/vendor", kind: "submodule" },
      { file: "__mocks__", kind: "link" },
      { file: "packages/ui/src/a\nb", kind: "link" },
    ]);

    const lines = moduleMockLinkFailure(links);

    expect(lines.slice(0, -1)).toEqual([
      "tests/unit/linked tracked link",
      "tests/unit/x.test.ts tracked link",
      "packages/api/tests/vendor tracked submodule",
      "__mocks__ tracked link",
      String.raw`packages/ui/src/a\nb tracked link`,
    ]);
    expect(lines.at(-1)).toMatch(/link or submodule/u);
    expect(lines.at(-1)).toMatch(/without the module mock gate reading it/u);
    expect(moduleMockLinkFailure([])).toEqual([]);
  });

  it("fails the --policy entry when it reads no file and passes one clean test file", () => {
    const empty = runPolicy({});
    const lines = empty.stderr.trimEnd().split("\n");

    expect(empty.status).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^The module mock gate read no file/u);
    expect(empty.stdout).toBe("");

    const clean = runPolicy({
      "tests/unit/clean.test.ts": `import { vi } from "vitest";\nvi.mock("next/headers");\n`,
    });

    expect(clean.status).toBe(0);
    expect(clean.stdout).toMatch(/^Module mock inventory: 1 entries/u);
  }, 30_000);

  it("fails the --policy entry with the located line of an offender in a temporary tree", () => {
    const result = runPolicy({
      "tests/unit/probe.test.ts": `import { vi } from "vitest";\nvi.mock("./target");\n`,
    });

    expect(result.status).toBe(1);
    expect(result.stderr.split("\n")[0]).toBe(
      "tests/unit/probe.test.ts:2:1 vi.mock ./target core-internal",
    );
  }, 30_000);

  it.skipIf(process.platform === "win32")(
    "fails the --policy entry with one located line for an offender in a tracked file whose name holds a line break",
    () => {
      const result = runPolicy({
        "tests/unit/a\nb.test.ts": `import { vi } from "vitest";\nvi.mock("./target");\n`,
      });

      expect(result.status).toBe(1);
      expect(result.stderr.trimEnd().split("\n")).toHaveLength(2);
      expect(result.stderr.split("\n")[0]).toBe(
        String.raw`tests/unit/a\nb.test.ts:2:1 vi.mock ./target core-internal`,
      );
    },
    30_000,
  );

  it.skipIf(process.platform === "win32")(
    "fails the --policy entry on each tracked link in the scanned trees without reading through it",
    () => {
      const clean = `import { vi } from "vitest";\nvi.mock("next/headers");\n`;

      const unlinked = runPolicy({ "tests/unit/clean.test.ts": clean });

      expect(unlinked.status).toBe(0);
      expect(unlinked.stdout).toMatch(/^Module mock inventory: 1 entries/u);

      const result = runPolicy(
        {
          "tests/unit/clean.test.ts": clean,
          "docs/linked/core.test.ts": `import { vi } from "vitest";\nvi.mock("@asym/api/shared/http-errors");\n`,
        },
        {
          "tests/unit/linked": "../../docs/linked",
          "tests/unit/gone.test.ts": "../../docs/missing.test.ts",
          __mocks__: "docs/linked",
        },
      );

      const lines = result.stderr.trimEnd().split("\n");

      expect(result.status).toBe(1);
      expect(lines.slice(0, -1)).toEqual([
        "__mocks__ tracked link",
        "tests/unit/gone.test.ts tracked link",
        "tests/unit/linked tracked link",
      ]);
      expect(lines.at(-1)).toMatch(/link or submodule/u);
      expect(result.stderr).not.toMatch(/ENOENT|EISDIR|Error/u);
    },
    30_000,
  );
});
