import { moduleProblems } from "../shared/module-rules";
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

export const writerProblems = (sources: Sources) =>
  moduleProblems(sources, {
    folder: WRITER,
    ownFile: OWN_FILE,
    imports: ALLOWED_IMPORTS,
    globals: ALLOWED_GLOBALS,
    characters: TRIGGERS,
  });
