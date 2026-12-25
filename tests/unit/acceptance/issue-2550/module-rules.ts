import ts from "typescript";

import { importsOf, parse } from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";

export const WRITER = "packages/lib/xlsx/";

const ALLOWED_IMPORTS = new Map([
  ["server-only", new Set<string>()],
  ["node:util", new Set(["promisify"])],
  ["node:zlib", new Set(["constants", "crc32", "deflateRaw"])],
  ["../csv", new Set(["startsFormula"])],
]);

const ALLOWED_GLOBALS = new Set([
  "AbortController",
  "AbortSignal",
  "Array",
  "ArrayBuffer",
  "AsyncGenerator",
  "AsyncIterable",
  "Buffer",
  "Error",
  "Iterable",
  "Map",
  "Math",
  "Object",
  "ReadableStream",
  "Required",
  "Set",
  "String",
  "TypeError",
  "Uint8Array",
  "undefined",
]);

const TRIGGERS = new Set(["=", "+", "-", "@", "\t", "\r", "\n", "'"]);

const OWN_FILE = /^\.\/[a-z]+$/;

function importProblems(tree: ts.SourceFile): string[] {
  return tree.statements.flatMap((statement) => {
    if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      !OWN_FILE.test(statement.moduleSpecifier.text)
    ) {
      return [`exports from ${statement.moduleSpecifier.text}`];
    }

    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      return [];
    }

    const { text } = statement.moduleSpecifier;
    const names = ALLOWED_IMPORTS.get(text);

    if (OWN_FILE.test(text)) {
      return [];
    }

    if (names === undefined) {
      return [`imports ${text}`];
    }

    const { importClause } = statement;

    if (importClause === undefined) {
      return [];
    }

    const { namedBindings } = importClause;

    if (
      importClause.name !== undefined ||
      namedBindings === undefined ||
      !ts.isNamedImports(namedBindings)
    ) {
      return [`imports all of ${text}`];
    }

    return namedBindings.elements
      .map(({ name, propertyName }) => (propertyName ?? name).text)
      .filter((name) => !names.has(name))
      .map((name) => `imports ${name} from ${text}`);
  });
}

function globalProblems(file: string, text: string): string[] {
  const options: ts.CompilerOptions = {
    noLib: true,
    noResolve: true,
    types: [],
    target: ts.ScriptTarget.Latest,
  };

  const tree = parse(file, text);
  const host = ts.createCompilerHost(options);

  const program = ts.createProgram([file], options, {
    ...host,
    getSourceFile: (name) => (name === file ? tree : undefined),
  });

  const problems = program.getSemanticDiagnostics(tree).flatMap((found) => {
    const [, name] =
      /^Cannot find name '([^':]+)'/.exec(
        ts.flattenDiagnosticMessageText(found.messageText, "\n"),
      ) ?? [];

    return name === undefined || ALLOWED_GLOBALS.has(name)
      ? []
      : [`uses ${name}`];
  });

  return [...new Set(problems)];
}

function wordProblems(tree: ts.SourceFile): string[] {
  const problems: string[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === "globalThis") {
      problems.push("uses globalThis");
    }

    if (ts.isStringLiteralLike(node) && TRIGGERS.has(node.text)) {
      problems.push(`states the character ${JSON.stringify(node.text)}`);
    }

    ts.forEachChild(node, visit);
  };

  visit(tree);

  return problems;
}

export function writerProblems(sources: Sources): string[] {
  return [...sources]
    .filter(([file]) => file.startsWith(WRITER))
    .flatMap(([file, text]) => {
      const tree = parse(file, text);

      const loaded = importsOf(text).filter(
        (specifier) =>
          !tree.statements.some(
            (statement) =>
              (ts.isImportDeclaration(statement) ||
                ts.isExportDeclaration(statement)) &&
              statement.moduleSpecifier !== undefined &&
              ts.isStringLiteral(statement.moduleSpecifier) &&
              statement.moduleSpecifier.text === specifier,
          ),
      );

      return [
        ...importProblems(tree),
        ...loaded.map((specifier) => `loads ${specifier} at run time`),
        ...globalProblems(file, text),
        ...wordProblems(tree),
      ].map((problem) => `${file}: ${problem}`);
    });
}
