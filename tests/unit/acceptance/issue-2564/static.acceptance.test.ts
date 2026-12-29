import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import ts from "typescript";

import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { importProfiles } from "../../../../packages/lib/import/profiles";
import { parse, repositorySources } from "../shared/phase-30-sources";
import { expectRealstackStep } from "../shared/realstack-step";

const READER = "@asym/lib/import/xlsx";
const NAME = "20270357366653_al2564_xlsx_files.sql";
const sources = repositorySources();

function usesOf(file: string) {
  const found: string[] = [];

  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier?.getText().includes("import/xlsx")
    ) {
      found.push(
        ts.isImportDeclaration(node) &&
          node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
          ? "types"
          : "static",
      );
    }

    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0]?.getText().includes("import/xlsx")
    ) {
      found.push("dynamic");
    }

    ts.forEachChild(node, visit);
  };

  visit(parse(file, sources.get(file) ?? ""));

  return found;
}

function reachedFrom(file: string, reached = new Set<string>()): Set<string> {
  if (reached.has(file)) {
    return reached;
  }

  reached.add(file);

  for (const [, specifier = ""] of readFileSync(file, "utf-8").matchAll(
    /(?:from|import)\s*\(?\s*"(\.[^"]+)"/gu,
  )) {
    const base = path.join(path.dirname(file), specifier);

    const next = [`${base}.ts`, `${base}/index.ts`, base].find(
      (each) => each.endsWith(".ts") && existsSync(each),
    );

    if (next !== undefined) {
      reachedFrom(next, reached);
    }
  }

  return reached;
}

describe("#2564 the Excel reader", () => {
  it("is loaded in one place, and only when an Excel file is read", () => {
    const users = [...sources].flatMap(([file, source]) =>
      !file.startsWith("packages/lib/import/") && source.includes("import/xlsx")
        ? [[file, usesOf(file)]]
        : [],
    );

    expect(users).toEqual([
      [
        "packages/api/src/admin/imports-migration/import-workbook.ts",
        ["types", "dynamic"],
      ],
    ]);
    expect(
      sources.get(
        "packages/api/src/admin/imports-migration/import-workbook.ts",
      ),
    ).toContain(`await import("${READER}")`);
  });

  it.each(["text", "cells", "profiles"])(
    "is not reached from the modules of %s",
    (folder) => {
      const reached = [
        ...reachedFrom(`packages/lib/import/${folder}/index.ts`),
      ];

      expect(reached.length).toBeGreaterThan(3);
      expect(reached.filter((file) => file.includes("/xlsx/"))).toEqual([]);
    },
  );
});

describe("#2564 the limits in the words of the page", () => {
  it("are those of the published profile", () => {
    const { workbook, maxFileBytes } = importProfiles.current("staff-import");

    expect({ ...workbook, maxFileBytes: maxFileBytes.xlsx }).toMatchObject({
      maxFileBytes: 50_000_000,
      maxExpandedBytes: 1_000_000_000,
      maxExpansionRatio: 100,
      maxMembers: 4096,
    });
    expect(OUTCOMES.excel_file_too_large.reason).toContain("50 MB");
    expect(OUTCOMES.excel_file_unpacks_too_large.reason).toContain("1 GB");
    expect(OUTCOMES.excel_file_packed_too_tightly.reason).toContain(
      "100 times",
    );
    expect(OUTCOMES.excel_file_has_too_many_parts.reason).toContain("4,096");
  });
});

describe("#2564 migration and CI", () => {
  it("names its rollback", () => {
    expect(readFileSync(`supabase/migrations/${NAME}`, "utf-8")).toContain(
      `Down: rollback_${NAME}`,
    );
  });

  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep("Verify tenant isolation (real stack)", [
      "tests/unit/acceptance/issue-2564/sheets.realstack.acceptance.test.ts",
    ]);
  });
});
