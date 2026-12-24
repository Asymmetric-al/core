import { matchesImageSignature } from "../upload/image-format";

export interface FileMarks {
  readonly head: Uint8Array;
  readonly tail: Uint8Array;
  readonly plainText: boolean;
}

export const FILE_EDGE_BYTES = 1024;

const TEXT_CONTROLS = new Set([0x09, 0x0a, 0x0d]);

export function isPlainText(bytes: Uint8Array): boolean {
  return bytes.every((byte) => byte >= 0x20 || TEXT_CONTROLS.has(byte));
}

const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

function isPdf({ head, tail }: FileMarks): boolean {
  return latin1(head).startsWith("%PDF-") && latin1(tail).includes("%%EOF");
}

function isCsv({ head, plainText }: FileMarks): boolean {
  return plainText && !latin1(head).startsWith("%PDF-");
}

const FILE_TYPES = {
  "application/pdf": { extensions: ["pdf"], matches: isPdf },
  "image/jpeg": {
    extensions: ["jpg", "jpeg"],
    matches: ({ head }: FileMarks) => matchesImageSignature(head, "image/jpeg"),
  },
  "image/png": {
    extensions: ["png"],
    matches: ({ head }: FileMarks) => matchesImageSignature(head, "image/png"),
  },
  "text/csv": { extensions: ["csv"], matches: isCsv },
} as const;

export type FileContentType = keyof typeof FILE_TYPES;

export function isFileContentType(value: string): value is FileContentType {
  return Object.hasOwn(FILE_TYPES, value);
}

export function contentMatchesType(
  marks: FileMarks,
  type: FileContentType,
): boolean {
  return FILE_TYPES[type].matches(marks);
}

export function extensionsForType(
  type: FileContentType,
): readonly [string, ...string[]] {
  return FILE_TYPES[type].extensions;
}
