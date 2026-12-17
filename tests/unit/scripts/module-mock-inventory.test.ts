import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  checkModuleMockInventory,
  classifySpecifier,
  collectModuleMocks,
} from "../../../scripts/verify/module-mock-inventory.mts";

function scan(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), "module-mock-inventory-"));

  try {
    for (const [file, source] of Object.entries(files)) {
      const target = path.join(root, file);

      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, source);
    }

    return collectModuleMocks(root, Object.keys(files).sort());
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
      path.resolve(
        "openspec/changes/adopt-ultracite-quality-toolchain/records/module-mock-inventory.json",
      ),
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
