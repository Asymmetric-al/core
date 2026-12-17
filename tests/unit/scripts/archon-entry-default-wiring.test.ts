import { readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const PACK = path.join(process.cwd(), "scripts/archon-factory/pack");

type Entry = {
  entry: string;
  operation: string;
  call: string;
  parameters: { required: number; total: number };
  imports: Record<string, string>;
  constants: Record<string, string>;
};

const ENTRIES: Entry[] = [
  {
    entry: "deliver/scripts/readiness.ts",
    operation: "runReadiness",
    call: 'runReadiness(openRound(), input("dispose"))',
    parameters: { required: 2, total: 3 },
    imports: {
      input: "../../.shared/round.mjs",
      openRound: "../../.shared/round.mjs",
      runReadiness: "./readiness-operation.ts",
    },
    constants: {},
  },
  {
    entry: "deliver/scripts/freeze.ts",
    operation: "freezeRound",
    call: "freezeRound(round)",
    parameters: { required: 1, total: 2 },
    imports: {
      openRound: "../../.shared/round.mjs",
      freezeRound: "./freeze-operation.ts",
    },
    constants: { round: "openRound()" },
  },
  {
    entry: "deliver/scripts/record.ts",
    operation: "recordRound",
    call: "recordRound(openRound())",
    parameters: { required: 1, total: 2 },
    imports: {
      openRound: "../../.shared/round.mjs",
      recordRound: "./record-operation.ts",
    },
    constants: {},
  },
  {
    entry: "select/scripts/admit.ts",
    operation: "admit",
    call: "admit(observeAdmission)",
    parameters: { required: 1, total: 1 },
    imports: {
      observeAdmission: "./admission-observations.mjs",
      admit: "./admit-operation.mjs",
    },
    constants: {},
  },
];

function parse(file: string) {
  return ts.createSourceFile(
    file,
    readFileSync(path.join(PACK, file), "utf-8"),
    ts.ScriptTarget.Latest,
    true,
  );
}

function nodesOf(source: ts.SourceFile) {
  const found: ts.Node[] = [];

  const visit = (node: ts.Node) => {
    found.push(node);
    ts.forEachChild(node, visit);
  };

  visit(source);

  return found;
}

function callsTo(source: ts.SourceFile, name: string) {
  return nodesOf(source).filter(
    (node): node is ts.CallExpression =>
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === name,
  );
}

function importsOf(source: ts.SourceFile) {
  return new Map(
    source.statements.filter(ts.isImportDeclaration).flatMap((declaration) => {
      const bindings = declaration.importClause?.namedBindings;

      if (
        !bindings ||
        !ts.isNamedImports(bindings) ||
        !ts.isStringLiteral(declaration.moduleSpecifier)
      ) {
        return [];
      }

      const specifier = declaration.moduleSpecifier.text;

      return bindings.elements.map(
        (element) => [element.name.text, specifier] as const,
      );
    }),
  );
}

function constantsOf(source: ts.SourceFile) {
  return new Map(
    source.statements
      .filter(ts.isVariableStatement)
      .flatMap((statement) => [...statement.declarationList.declarations])
      .flatMap((declaration) =>
        ts.isIdentifier(declaration.name) && declaration.initializer
          ? [
              [
                declaration.name.text,
                declaration.initializer.getText(source),
              ] as const,
            ]
          : [],
      ),
  );
}

function parametersOf(file: string, name: string) {
  const declaration = nodesOf(parse(file)).find(
    (node): node is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(node) && node.name?.text === name,
  );

  const parameters = declaration?.parameters ?? [];

  return {
    required: parameters.filter(
      (parameter) =>
        !parameter.initializer &&
        !parameter.questionToken &&
        !parameter.dotDotDotToken,
    ).length,
    total: parameters.length,
  };
}

describe("factory entries run their operation with its default wiring", () => {
  it.each(ENTRIES)(
    "$entry calls $operation once, passing only the parameters it has no default for",
    ({ entry, operation, call, parameters }) => {
      const source = parse(entry);
      const specifier = importsOf(source).get(operation) ?? "";
      const calls = callsTo(source, operation);

      expect(calls.map((node) => node.getText(source))).toEqual([call]);
      expect(
        parametersOf(
          path.posix.join(path.posix.dirname(entry), specifier),
          operation,
        ),
      ).toEqual(parameters);
      expect(calls[0]?.arguments).toHaveLength(parameters.required);
    },
  );

  it.each(ENTRIES)(
    "$entry takes every name its $operation call uses from the real modules",
    ({ entry, imports, constants }) => {
      const source = parse(entry);

      expect(Object.fromEntries(importsOf(source))).toMatchObject(imports);
      expect(Object.fromEntries(constantsOf(source))).toMatchObject(constants);
    },
  );
});
