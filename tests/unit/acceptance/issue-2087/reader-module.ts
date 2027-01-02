import { importsOf, parse } from "../shared/phase-30-sources";
import { moduleProblems } from "../shared/module-rules";
import type { Sources } from "../shared/phase-30-sources";
import ts from "typescript";

export const READER = "packages/lib/import/xlsx/";

const WRITERS = ["packages/lib/xlsx/", "packages/api/src/shared/stored-zip.ts"];

const WRITES_ONLY = new Set(["constants", "crc32", "deflateRaw"]);

const ARCHIVE_OR_XML =
  /^(?:node:)?zlib$|sax|(?:^|[-/])xml|xml(?:$|[-/])|xlsx|exceljs|sheetjs|zip|inflate|pako|fflate|yauzl|yazl|unzipper|archiver/iu;

const OWN_CODE = /^(?:\.|@asym\/|@\/)/u;

export const readerProblems = (sources: Sources) =>
  moduleProblems(sources, {
    folder: READER,
    ownFile: /^(?:\.\/[a-z]+|\.\.\/text(?:\/[a-z]+)?)$/u,
    imports: new Map([
      ["node:timers/promises", new Set(["setImmediate"])],
      ["node:zlib", new Set(["crc32", "createInflateRaw"])],
      ["saxes", new Set(["SaxesParser"])],
    ]),
    globals: new Set([
      "Array",
      "AsyncGenerator",
      "AsyncIterable",
      "Awaited",
      "Buffer",
      "Error",
      "Exclude",
      "Extract",
      "Map",
      "Math",
      "Number",
      "Object",
      "Omit",
      "Parameters",
      "Pick",
      "Promise",
      "Readonly",
      "ReadonlyMap",
      "ReadonlySet",
      "Record",
      "ReturnType",
      "Set",
      "String",
      "TextDecoder",
      "TypeError",
      "Uint8Array",
      "Uint32Array",
      "undefined",
    ]),
    characters: new Set(),
    refusesHiddenCode: true,
  });

function namesFrom(text: string, specifier: string): string[] {
  return parse("module.ts", text).statements.flatMap((statement) => {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== specifier
    ) {
      return [];
    }

    const bindings = statement.importClause?.namedBindings;

    return bindings !== undefined && ts.isNamedImports(bindings)
      ? bindings.elements.map(
          ({ name, propertyName }) => (propertyName ?? name).text,
        )
      : ["everything"];
  });
}

function onlyWrites(file: string, text: string, specifier: string): boolean {
  const names = namesFrom(text, specifier);

  return (
    WRITERS.some((writer) => file.startsWith(writer)) &&
    specifier === "node:zlib" &&
    names.length > 0 &&
    names.every((name) => WRITES_ONLY.has(name))
  );
}

export function otherReaders(sources: Sources): string[] {
  return [...sources].flatMap(([file, text]) =>
    file.startsWith(READER)
      ? []
      : [...new Set(importsOf(text))].flatMap((specifier) =>
          OWN_CODE.test(specifier) ||
          !ARCHIVE_OR_XML.test(specifier) ||
          onlyWrites(file, text, specifier)
            ? []
            : [`${file}: imports ${specifier}`],
        ),
  );
}
