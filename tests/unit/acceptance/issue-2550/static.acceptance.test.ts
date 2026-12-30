import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { compileNativeOverlay } from "../../../setup/native-compiler";
import type { NativeDiagnostic } from "../../../setup/native-compiler";
import {
  importsOf,
  repositorySources,
  resolve,
} from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";
import { WRITER, writerProblems } from "./module-rules";

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const INDEX = `${WRITER}index.ts`;

describe("#2550 writer code", () => {
  let sources: Sources;

  beforeAll(() => {
    sources = repositorySources();
  });

  const withLine = (line: string): Sources =>
    new Map([...sources, [INDEX, `${sources.get(INDEX) ?? ""}\n${line}`]]);

  it("only writes, inside the server, with the shared formula test", () => {
    expect(
      [...sources.keys()].filter((file) => file.startsWith(WRITER)),
    ).toEqual(
      ["index", "parts", "sheet", "text", "types", "zip"].map(
        (name) => `${WRITER}${name}.ts`,
      ),
    );
    expect(writerProblems(sources)).toEqual([]);
    expect(importsOf(sources.get(INDEX) ?? "")).toContain("server-only");
    expect(sources.get(`${WRITER}sheet.ts`)).toContain("startsFormula(value)");
  });

  it.each([
    [
      'import { inflateRaw } from "node:zlib";',
      "imports inflateRaw from node:zlib",
    ],
    ['import * as zlib from "node:zlib";', "imports all of node:zlib"],
    ['import { createWriteStream } from "node:fs";', "imports node:fs"],
    ['import { tmpdir } from "node:os";', "imports node:os"],
    ['import { request } from "node:https";', "imports node:https"],
    ['import { generateText } from "ai";', "imports ai"],
    [
      'import { captureException } from "@sentry/nextjs";',
      "imports @sentry/nextjs",
    ],
    [
      'import { createClient } from "@asym/database/supabase";',
      "imports @asym/database/supabase",
    ],
    [
      'import { csvSafeCell } from "../csv";',
      "imports csvSafeCell from ../csv",
    ],
    ['export { readFileSync } from "node:fs";', "exports from node:fs"],
    ['export * from "node:zlib";', "exports from node:zlib"],
    ['const files = await import("node:fs");', "loads node:fs at run time"],
    ['console.log("cell");', "uses console"],
    ['await fetch("https://example.org");', "uses fetch"],
    ["process.stdout.write(name);", "uses process"],
    ["globalThis.fetch(name);", "uses globalThis"],
    ['const triggers = ["="];', 'states the character "="'],
    [`const safe = "'" + name;`, `states the character "'"`],
  ])("refuses %s", (line, problem) => {
    expect(writerProblems(withLine(line))).toContain(`${INDEX}: ${problem}`);
  });

  it("has only the two guarded import downloads as callers and no second workbook writer", () => {
    const callers = [...sources].filter(
      ([file, text]) =>
        !file.startsWith(WRITER) &&
        importsOf(text).some((specifier) =>
          resolve(sources, file, specifier)?.startsWith(WRITER),
        ),
    );

    expect(callers.map(([file]) => file)).toEqual([
      "packages/api/src/admin/imports-migration/results-download.ts",
      "packages/api/src/admin/imports-migration/row-download.ts",
    ]);

    for (const [, text] of callers) {
      expect(text).toContain('import { writeWorkbook } from "@asym/lib/xlsx"');
    }
  });

  it("is recorded in the qualification record as own code that only writes", () => {
    const record = readFileSync(
      path.join(
        ROOT,
        "docs/features/imports-migration/parser-qualification.md",
      ),
      "utf-8",
    );

    expect(record).toContain("`@asym/lib/import/text`");
    expect(record).toContain("`@asym/lib/xlsx`");
    expect(record).toContain("only to write");
  });
});

describe("#2550 types", () => {
  const PROBE = path.join(ROOT, "packages/lib/xlsx/type-probe.ts");

  const HEAD = `import { writeWorkbook } from "./index";
import type { WorkbookSheet } from "./index";
declare const sheet: WorkbookSheet;
declare const numbers: AsyncIterable<readonly number[]>;
`;

  const ACCEPTED = [
    "export const a = new Response(writeWorkbook([sheet]));",
    'export const b: WorkbookSheet = { name: "A", columns: [{ header: "a", width: 9 }], rows: [["a"]] };',
  ];

  const REFUSED = [
    ["a number", "export const c: WorkbookSheet = { ...sheet, rows: [[1]] };"],
    [
      "a date",
      "export const d: WorkbookSheet = { ...sheet, rows: [[new Date()]] };",
    ],
    ["a null", "export const e: WorkbookSheet = { ...sheet, rows: [[null]] };"],
    [
      "a source of numbers",
      "export const f: WorkbookSheet = { ...sheet, rows: numbers };",
    ],
    [
      "a column type",
      'export const g: WorkbookSheet = { ...sheet, columns: [{ header: "a", type: "number" }] };',
    ],
    [
      "a number format",
      'export const h: WorkbookSheet = { ...sheet, columns: [{ header: "a", format: "0.00" }] };',
    ],
    [
      "a way round the protection",
      "export const i: WorkbookSheet = { ...sheet, quotePrefix: false };",
    ],
    [
      "a second argument",
      "export const j = writeWorkbook([sheet], { protect: false });",
    ],
  ] as const;

  let probed: NativeDiagnostic[];
  const first = HEAD.split("\n").length;

  beforeAll(() => {
    const { diagnostics } = compileNativeOverlay({
      config: path.join(ROOT, "packages/lib/tsconfig.json"),
      compilerOptions: { noEmit: true, incremental: false, rootDir: ROOT },
      roots: [PROBE],
      files: new Map([
        [
          PROBE,
          `${HEAD}${[...ACCEPTED, ...REFUSED.map(([, line]) => line)].join("\n")}\n`,
        ],
      ]),
    });

    probed = diagnostics.filter(({ file }) => file === PROBE);
  });

  it("accepts text columns and rows", () => {
    expect(probed.filter(({ line }) => line < first + ACCEPTED.length)).toEqual(
      [],
    );
  });

  it.each(REFUSED.map(([name], index) => [name, index] as const))(
    "refuses %s",
    (_name, index) => {
      expect(
        probed.filter(({ line }) => line === first + ACCEPTED.length + index),
      ).toHaveLength(1);
    },
  );
});
