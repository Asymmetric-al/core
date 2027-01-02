import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import * as reader from "@asym/lib/import/xlsx";
import { importProfiles } from "@asym/lib/import/profiles";

import {
  DOMAIN,
  importsOf,
  repositorySources,
  resolve,
} from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";
import { otherReaders, READER, readerProblems } from "./reader-module";

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const INDEX = `${READER}index.ts`;

const manifest = z.looseObject({
  dependencies: z.record(z.string(), z.string()),
});

describe("#2087 S1 the module", () => {
  let sources: Sources;

  beforeAll(() => {
    sources = repositorySources();
  });

  const withLine = (file: string, line: string): Sources =>
    new Map([...sources, [file, `${sources.get(file) ?? ""}\n${line}`]]);

  it("has no way to the network, the disk, the clock, a process or a log", () => {
    expect(sources.has(INDEX)).toBe(true);
    expect(readerProblems(sources)).toEqual([]);
  });

  it.each([
    ['import { request } from "node:https";', "imports node:https"],
    [
      'import { readFile } from "node:fs/promises";',
      "imports node:fs/promises",
    ],
    [
      'import { spawn } from "node:child_process";',
      "imports node:child_process",
    ],
    ['import { runInNewContext } from "node:vm";', "imports node:vm"],
    [
      'import { gunzipSync } from "node:zlib";',
      "imports gunzipSync from node:zlib",
    ],
    ['import * as zlib from "node:zlib";', "imports all of node:zlib"],
    ['import { read } from "xlsx";', "imports xlsx"],
    ['import { importProfiles } from "../profiles";', "imports ../profiles"],
    ['const more = await import("node:net");', "loads node:net at run time"],
    ['await fetch("https://example.org");', "uses fetch"],
    ["console.log(name);", "uses console"],
    ["process.stdout.write(name);", "uses process"],
    ["const now = Date.now();", "uses Date"],
    ["const run = eval(formula);", "uses eval"],
    ["const run = new Function(formula);", "uses Function"],
    ["globalThis.fetch(name);", "uses globalThis"],
    ['const run = (() => 0).constructor("x")();', "uses constructor"],
    ['const name = "constructor";', "uses constructor"],
    ["const name = `constructor`;", "uses constructor"],
    ["const { constructor: make } = [];", "uses constructor"],
    ["const more = await import(name);", "loads code at run time"],
    [`const more = await import(\`node:\${name}\`);`, "loads code at run time"],
    ['const place = import.meta.resolve("x");', "uses import.meta"],
    [
      "declare const fetch: (place: string) => void;",
      "declares what it does not import",
    ],
    ["declare var process: unknown;", "declares what it does not import"],
    [
      "declare global { var fetch: unknown }",
      "declares what it does not import",
    ],
    [
      ["// @", 'ts-ignore\nawait fetch("https://example.org");'].join(""),
      "silences the type check",
    ],
    [
      ["// @", 'ts-expect-error\nawait fetch("https://example.org");'].join(""),
      "silences the type check",
    ],
    [["/* @", "ts-nocheck */"].join(""), "silences the type check"],
  ])("refuses %s", (line, problem) => {
    expect(readerProblems(withLine(INDEX, line))).toContain(
      `${INDEX}: ${problem}`,
    );
  });

  it("is the only place that reads an archive or XML", () => {
    expect(otherReaders(sources)).toEqual([]);
  });

  it.each([
    'import { inflateRawSync } from "node:zlib";',
    'import * as zlib from "zlib";',
    'import { SaxesParser } from "saxes";',
    'import { XMLParser } from "fast-xml-parser";',
    'import JSZip from "jszip";',
    'const { read } = await import("xlsx");',
  ])("refuses a second reader: %s", (line) => {
    for (const file of [
      `${DOMAIN}fixture.ts`,
      "packages/lib/import/text/reader.ts",
      "packages/lib/xlsx/zip.ts",
      "packages/api/src/shared/stored-zip.ts",
    ]) {
      expect(otherReaders(withLine(file, line))).toEqual([
        expect.stringContaining(`${file}: imports`),
      ]);
    }
  });

  it("has one caller in the product, which reads a People import", () => {
    const callers = [...sources].filter(
      ([file, text]) =>
        !file.startsWith(READER) &&
        importsOf(text).some((specifier) =>
          resolve(sources, file, specifier)?.startsWith(READER),
        ),
    );

    expect(callers.map(([file]) => file).toSorted()).toEqual([
      "packages/api/src/admin/imports-migration/import-workbook.ts",
    ]);
    expect(
      importProfiles.versions.flatMap((profile) =>
        "workbook" in profile ? [`${profile.id} ${profile.version}`] : [],
      ),
    ).toEqual(["staff-import 3", "staff-import 4", "switch-import 1"]);
  });

  it("gives three functions and nothing else", () => {
    expect(Object.keys(reader).toSorted()).toEqual([
      "readFirstWorkbookRows",
      "readWorkbookInParts",
      "readWorkbookSheets",
    ]);
  });

  it("pins the XML parser to one version, in one package, as the record says", () => {
    const { dependencies } = manifest.parse(
      JSON.parse(
        readFileSync(path.join(ROOT, "packages/lib/package.json"), "utf-8"),
      ),
    );

    const record = readFileSync(
      path.join(
        ROOT,
        "docs/features/imports-migration/parser-qualification.md",
      ),
      "utf-8",
    );

    expect(dependencies.saxes).toBe("6.0.0");
    expect(record).toContain("`saxes` 6.0.0");
    expect(record).toContain("`@asym/lib/import/xlsx`");
  });
});
