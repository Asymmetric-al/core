import ts from "typescript";

import type { ImportProfile } from "@asym/lib/import/profiles";

import { createdTables, PHASE_30_MIGRATION } from "../issue-2546/source-rules";
import {
  calledName,
  DOMAIN,
  importsOf,
  inPhase30Folder,
  parse,
  resolutionCandidates,
} from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";

const READERS = ["packages/lib/import/text/", "packages/lib/import/xlsx/"];
const PROFILES = "packages/lib/import/profiles/";

const SEAM = "packages/lib/import/";

const LIMIT_NAMES = new Set([
  "archive",
  "bounds",
  "entryMaxBytes",
  "maxCellBytes",
  "maxColumns",
  "maxFileBytes",
  "maxRowBytes",
  "maxRows",
  "maxSlots",
  "maxTotalBytes",
  "maxTotalRows",
  "switchTotals",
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

const CHECK_RESULTS = new Set([
  "ImportArchiveEntryAccepted",
  "ImportArchiveEntryCheck",
  "ImportFileAccepted",
  "ImportFileCheck",
]);

const OWN_CODE = /^(?:\.|@asym\/|@\/)/;

const FILE_LIBRARY =
  /csv|tsv|papaparse|xlsx|excel|sheetjs|spreadsheet|zip|zlib|inflate|deflate|pako|fflate|yauzl|yazl|archiver|decompress/i;

const SELF_IMPORT_TABLE = /(?:self_import|preparation_contacts)/iu;

const inFolder = (folder: string) => (file: string) => file.startsWith(folder);

function bySource<T>(scan: (file: string, text: string) => T) {
  const latest = new Map<string, { text: string; result: T }>();

  return (file: string, text: string): T => {
    const previous = latest.get(file);

    if (previous?.text === text) {
      return previous.result;
    }

    const result = scan(file, text);

    latest.set(file, { text, result });

    return result;
  };
}

const readerScope = bySource((file, text) => ({
  inPhase30: inPhase30Folder(file),
  imports: importsOf(text)
    .map((specifier) => resolutionCandidates(file, specifier))
    .filter((paths) =>
      paths.some((path) => path.startsWith(DOMAIN) || path.startsWith(SEAM)),
    ),
}));

function readerFiles(sources: Sources, includeSeamCallers = false): string[] {
  const files: string[] = [];

  for (const [file, text] of sources) {
    const { inPhase30, imports } = readerScope(file, text);

    const matches =
      inPhase30 ||
      imports.some((paths) => {
        const target = paths.find((path) => sources.has(path));

        return (
          target?.startsWith(DOMAIN) ||
          (includeSeamCallers && target?.startsWith(SEAM))
        );
      });

    if (matches) {
      files.push(file);
    }
  }

  return files;
}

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

const isNameLength = (node: ts.Node) =>
  ts.isVariableDeclaration(node) &&
  ts.isIdentifier(node.name) &&
  node.name.text.endsWith("_NAME_LIMIT") &&
  node.initializer !== undefined &&
  ts.isNumericLiteral(node.initializer);

const numbersIn = bySource((file, text) => {
  const found = new Set<number>();

  const visit = (node: ts.Node) => {
    if (isNameLength(node)) {
      return;
    }

    const value = numberIn(node);

    if (value !== undefined) {
      found.add(value);

      return;
    }

    ts.forEachChild(node, visit);
  };

  visit(parse(file, text));

  return found;
});

export function limitProblems(
  sources: Sources,
  versions: readonly ImportProfile[],
): string[] {
  const limits = new Set(
    versions.flatMap((profile) => {
      const { maxFileBytes, bounds, workbook, archive } = profile;

      const switchTotals =
        profile.secondHeavyJob === "waiting_to_start"
          ? profile.switchTotals
          : undefined;

      return [
        maxFileBytes.csv,
        maxFileBytes.tsv,
        maxFileBytes.txt,
        maxFileBytes.xlsx,
        ...(maxFileBytes.zip === undefined ? [] : [maxFileBytes.zip]),
        bounds.maxRows,
        bounds.maxSlots,
        bounds.maxCellBytes,
        bounds.maxColumns,
        ...(bounds.maxRowBytes === undefined ? [] : [bounds.maxRowBytes]),
        ...(workbook === undefined
          ? []
          : [
              workbook.maxMembers,
              workbook.maxExpandedBytes,
              workbook.maxRowBytes,
              workbook.maxMergedAreas,
              workbook.maxFormulaAreas,
              workbook.maxFilledSlots,
              workbook.maxTextBytes,
            ]),
        ...(archive === undefined
          ? []
          : [archive.maxMembers, archive.maxExpandedBytes]),
        ...(switchTotals === undefined
          ? []
          : [switchTotals.maxTotalBytes, switchTotals.maxTotalRows]),
      ];
    }),
  );

  const files = new Set([
    ...READERS.flatMap((folder) =>
      [...sources.keys()].filter(inFolder(folder)),
    ),
    ...readerFiles(sources),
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
    ...readerFiles(sources),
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
  const checks = new Set([
    ...localNames(tree, "checkImportFile"),
    ...localNames(tree, "checkImportArchiveEntry"),
  ]);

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

const callerFileProblems = bySource((file, text) => {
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
});

export function callerProblems(sources: Sources): string[] {
  return readerFiles(sources, true).flatMap((file) =>
    file.startsWith(SEAM)
      ? []
      : callerFileProblems(file, sources.get(file) ?? ""),
  );
}

export function selfImportTableProblems(migrations: Sources): string[] {
  return [...migrations]
    .filter(([, sql]) => PHASE_30_MIGRATION.test(sql))
    .flatMap(([file, sql]) =>
      createdTables(sql)
        .filter((table) => SELF_IMPORT_TABLE.test(table))
        .map((table) => `${file}: creates self-import table ${table}`),
    );
}
