import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const PACKAGE = "packages/ontology";

const Manifest = z.looseObject({
  exports: z.record(z.string(), z.string()),
});

const Tsconfig = z.object({
  compilerOptions: z.looseObject({}),
  include: z.array(z.string()),
});

const manifest = Manifest.parse(
  JSON.parse(readFileSync(`${PACKAGE}/package.json`, "utf-8")),
);

const tsconfig = Tsconfig.parse(
  JSON.parse(readFileSync(`${PACKAGE}/tsconfig.json`, "utf-8")),
);

function moduleReference(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return node.moduleSpecifier;
  }

  if (ts.isExternalModuleReference(node)) {
    return node.expression;
  }

  if (ts.isImportTypeNode(node)) {
    return ts.isLiteralTypeNode(node.argument)
      ? node.argument.literal
      : node.argument;
  }

  const loadsModule =
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"));

  return loadsModule ? node.arguments[0] : undefined;
}

function importsFromOutside(source: string): string[] {
  const file = ts.createSourceFile(
    "entry.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );

  const outside = [
    ...file.referencedFiles,
    ...file.typeReferenceDirectives,
    ...file.libReferenceDirectives,
  ].map(({ fileName }) => fileName);

  const visit = (node: ts.Node): void => {
    const reference = moduleReference(node);

    if (reference) {
      const isOwnFile =
        ts.isStringLiteralLike(reference) &&
        /^\.\/(?!.*\.\.)/.test(reference.text);

      if (!isOwnFile) {
        outside.push(
          ts.isStringLiteralLike(reference)
            ? reference.text
            : reference.getText(file),
        );
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(file);

  return outside;
}

const sources = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "--", PACKAGE],
  { encoding: "utf-8" },
)
  .split("\n")
  .filter((file) => /\.[cm]?[jt]sx?$/.test(file));

describe("@asym/ontology stands alone", () => {
  it("depends on nothing at runtime", () => {
    expect(
      Object.keys(manifest).filter((key) => /dependencies$/i.test(key)),
    ).toEqual(["devDependencies"]);
  });

  it("offers one way in, its index", () => {
    expect(manifest.exports).toEqual({ ".": "./src/index.ts" });
  });

  it("compiles without the Node and browser types", () => {
    expect(tsconfig.compilerOptions).toMatchObject({
      lib: ["ES2022"],
      types: [],
    });

    expect(tsconfig.include).toEqual(["src/**/*.ts"]);
  });

  it("keeps all its code where that configuration compiles it", () => {
    expect(sources).toContain(`${PACKAGE}/src/index.ts`);
    expect(
      sources.filter((file) => !/^packages\/ontology\/src\/.+\.ts$/.test(file)),
    ).toEqual([]);
  });

  it("imports only its own files", () => {
    expect(
      sources.flatMap((file) =>
        importsFromOutside(readFileSync(file, "utf-8")),
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "a workspace package",
      'import { x } from "@asym/api/crm";',
      "@asym/api/crm",
    ],
    ["Node", 'import { readFileSync } from "node:fs";', "node:fs"],
    [
      "a sibling package by path",
      'export * from "../../api/src";',
      "../../api/src",
    ],
    ["a package while it runs", 'export const x = import("zod");', "zod"],
    [
      "a workspace package under a namespace",
      'export * as crm from "@asym/api/crm";',
      "@asym/api/crm",
    ],
    [
      "a type from a workspace package",
      'export type Concept = import("@asym/api/crm").CrmIdentityConcept;',
      "@asym/api/crm",
    ],
    ["a required module", 'export const x = require("node:fs");', "node:fs"],
    [
      "a module whose name is worked out while it runs",
      'const name = "node:fs"; export const x = import(name);',
      "name",
    ],
    [
      "browser types by a directive",
      '/// <reference lib="dom" />\nexport const x = 1;',
      "dom",
    ],
  ])("notices an import of %s", (_name, source, specifier) => {
    expect(importsFromOutside(source)).toEqual([specifier]);
  });
});
