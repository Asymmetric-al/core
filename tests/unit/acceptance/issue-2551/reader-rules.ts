import ts from "typescript";

import type { ImportProfile } from "@asym/lib/import/profiles";

import { importsOf, parse, phase30Files } from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";

const READER = "packages/lib/import/text/";
const PROFILES = "packages/lib/import/profiles/";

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
    ]),
  );

  const files = new Set([
    ...[...sources.keys()].filter(inFolder(READER)),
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
