import ts from "typescript";

import type { ImportProfile } from "@asym/lib/import/profiles";

import {
  calledName,
  importsOf,
  parse,
  phase30Files,
  resolve,
} from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";

const READERS = ["packages/lib/import/text/", "packages/lib/import/xlsx/"];
const PROFILES = "packages/lib/import/profiles/";

const SEAM = "packages/lib/import/";

const LIMIT_NAMES = new Set([
  "bounds",
  "maxCellBytes",
  "maxColumns",
  "maxFileBytes",
  "maxRowBytes",
  "maxRows",
  "maxSlots",
]);

const WORKBOOK_LIMIT_NAMES = new Set([
  "maxExpandedBytes",
  "maxExpansionRatio",
  "maxFilledSlots",
  "maxFormatLength",
  "maxFormulaAreas",
  "maxHeldBytes",
  "maxMembers",
  "maxMergedAreas",
  "maxNameLength",
  "maxRowBytes",
  "maxTextBytes",
  "maxXmlAttributes",
  "maxXmlDepth",
  "maxXmlPrefixes",
]);

const PROFILE_POSITIONS = new Map([
  ["readText", 2],
  ["readTextInParts", 2],
  ["readFirstRows", 2],
  ["readWorkbookInParts", 2],
  ["readFirstWorkbookRows", 2],
  ["readWorkbookSheets", 1],
]);

const CHECK_RESULTS = new Set(["ImportFileAccepted", "ImportFileCheck"]);

const OWN_CODE = /^(?:\.|@asym\/|@\/)/;

const FILE_LIBRARY =
  /csv|tsv|papaparse|xlsx|excel|sheetjs|spreadsheet|zip|zlib|inflate|deflate|pako|fflate|yauzl|yazl|archiver|decompress/i;

const inFolder = (folder: string) => (file: string) => file.startsWith(folder);

function numberIn(node: ts.Node): number | undefined {
  if (ts.isParenthesizedExpression(node)) {
    return numberIn(node.expression);
  }

  if (ts.isNumericLiteral(node)) {
    return Number(node.text);
  }

  if (!ts.isBinaryExpression(node)) {
    return undefined;
  }

  const left = numberIn(node.left);
  const right = numberIn(node.right);

  if (left === undefined || right === undefined) {
    return undefined;
  }

  if (node.operatorToken.kind === ts.SyntaxKind.AsteriskToken) {
    return left * right;
  }

  return node.operatorToken.kind === ts.SyntaxKind.AsteriskAsteriskToken
    ? left ** right
    : undefined;
}

function numbersIn(file: string, text: string): Set<number> {
  const found = new Set<number>();

  const visit = (node: ts.Node) => {
    const value = numberIn(node);

    if (value !== undefined) {
      found.add(value);
    }

    ts.forEachChild(node, visit);
  };

  visit(parse(file, text));

  return found;
}

export function limitProblems(
  sources: Sources,
  versions: readonly ImportProfile[],
): string[] {
  const limits = new Set(
    versions.flatMap(({ maxFileBytes, bounds }) => [
      maxFileBytes.csv,
      maxFileBytes.tsv,
      maxFileBytes.txt,
      maxFileBytes.xlsx,
      bounds.maxRows,
      bounds.maxSlots,
      bounds.maxCellBytes,
      bounds.maxColumns,
      ...(bounds.maxRowBytes === undefined ? [] : [bounds.maxRowBytes]),
    ]),
  );

  const files = new Set([
    ...READERS.flatMap((folder) =>
      [...sources.keys()].filter(inFolder(folder)),
    ),
    ...phase30Files(sources).modules,
  ]);

  return [...files].flatMap((file) =>
    [...numbersIn(file, sources.get(file) ?? "")].flatMap((value) =>
      limits.has(value) ? [`${file}: states the profile limit ${value}`] : [],
    ),
  );
}

export function libraryProblems(sources: Sources): string[] {
  const files = new Set([
    ...[...sources.keys()].filter(inFolder(PROFILES)),
    ...phase30Files(sources).modules,
  ]);

  return [...files].flatMap((file) =>
    importsOf(sources.get(file) ?? "").flatMap((specifier) =>
      !OWN_CODE.test(specifier) && FILE_LIBRARY.test(specifier)
        ? [`${file}: imports ${specifier}`]
        : [],
    ),
  );
}

function localNames(tree: ts.SourceFile, exported: string): Set<string> {
  const names = new Set([exported]);

  const visit = (node: ts.Node) => {
    if (
      (ts.isImportSpecifier(node) || ts.isBindingElement(node)) &&
      node.propertyName?.getText() === exported
    ) {
      names.add(node.name.getText());
    }

    ts.forEachChild(node, visit);
  };

  visit(tree);

  return names;
}

function holdsCheckResult(
  node: ts.ParameterDeclaration | ts.VariableDeclaration,
  checks: ReadonlySet<string>,
): boolean {
  if (ts.isVariableDeclaration(node)) {
    return (
      node.initializer !== undefined &&
      ts.isCallExpression(node.initializer) &&
      checks.has(calledName(node.initializer.expression))
    );
  }

  return (
    node.type !== undefined &&
    ts.isTypeReferenceNode(node.type) &&
    CHECK_RESULTS.has(node.type.typeName.getText())
  );
}

function checkResults(tree: ts.SourceFile): Set<string> {
  const checks = localNames(tree, "checkImportFile");
  const held = new Set<string>();
  const others = new Set<string>();

  const visit = (node: ts.Node) => {
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
      ts.isIdentifier(node.name)
    ) {
      (holdsCheckResult(node, checks) ? held : others).add(node.name.text);
    }

    ts.forEachChild(node, visit);
  };

  visit(tree);

  return new Set([...held].filter((name) => !others.has(name)));
}

function limitSet(node: ts.Node): string | undefined {
  if (!(
    ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)
  )) {
    return undefined;
  }

  const name = ts.isComputedPropertyName(node.name)
    ? node.name.expression
    : node.name;

  return (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) &&
    (LIMIT_NAMES.has(name.text) || WORKBOOK_LIMIT_NAMES.has(name.text))
    ? name.text
    : undefined;
}

function callerFileProblems(file: string, text: string): string[] {
  const tree = parse(file, text);

  const readers = new Map(
    [...PROFILE_POSITIONS].flatMap(([exported, position]) =>
      [...localNames(tree, exported)].map((name) => [name, position] as const),
    ),
  );

  const proposers = new Set([
    ...localNames(tree, "proposeSeparator"),
    ...localNames(tree, "proposeSeparatorInParts"),
  ]);

  const lists = localNames(tree, "createImportProfiles");
  const results = checkResults(tree);
  const problems = new Set<string>();

  const isFromCheck = (value: ts.Expression | undefined, name: string) =>
    value !== undefined &&
    ts.isPropertyAccessExpression(value) &&
    value.name.text === name &&
    ts.isIdentifier(value.expression) &&
    results.has(value.expression.text);

  const isTypeChecked = (options: ts.Expression | undefined) =>
    options !== undefined &&
    ts.isObjectLiteralExpression(options) &&
    options.properties.some(
      (property) =>
        ts.isPropertyAssignment(property) &&
        property.name.getText() === "fileType" &&
        isFromCheck(property.initializer, "type"),
    );

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const called = calledName(node.expression);

      const position = readers.get(called);

      if (
        position !== undefined &&
        !isFromCheck(node.arguments[position], "target")
      ) {
        problems.add("reads a file with a profile that no check handed out");
      }

      if (proposers.has(called) && !isTypeChecked(node.arguments[1])) {
        problems.add("proposes a separator for a file type no check accepted");
      }

      if (lists.has(called)) {
        problems.add("makes its own list of profiles");
      }
    }

    const limit = limitSet(node);

    if (limit !== undefined) {
      problems.add(`sets ${limit}`);
    }

    ts.forEachChild(node, visit);
  };

  visit(tree);

  return [...problems].map((problem) => `${file}: ${problem}`);
}

export function callerProblems(sources: Sources): string[] {
  const { modules } = phase30Files(sources);

  const usesSeam = (file: string, text: string) =>
    importsOf(text).some((specifier) =>
      resolve(sources, file, specifier)?.startsWith(SEAM),
    );

  return [...sources].flatMap(([file, text]) =>
    !file.startsWith(SEAM) && (modules.has(file) || usesSeam(file, text))
      ? callerFileProblems(file, text)
      : [],
  );
}
