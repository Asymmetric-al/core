import { matchesImageSignature } from "../upload/image-format";

export interface FileEdges {
  readonly head: Uint8Array;
  readonly tail: Uint8Array;
}

export const FILE_EDGE_BYTES = 1024;

const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

function isPdf({ head, tail }: FileEdges): boolean {
  return latin1(head).startsWith("%PDF-") && latin1(tail).includes("%%EOF");
}

const FILE_TYPES = {
  "application/pdf": { extensions: ["pdf"], matches: isPdf },
  "image/jpeg": {
    extensions: ["jpg", "jpeg"],
    matches: ({ head }: FileEdges) => matchesImageSignature(head, "image/jpeg"),
  },
  "image/png": {
    extensions: ["png"],
    matches: ({ head }: FileEdges) => matchesImageSignature(head, "image/png"),
  },
} as const;

export type FileContentType = keyof typeof FILE_TYPES;

export function isFileContentType(value: string): value is FileContentType {
  return Object.hasOwn(FILE_TYPES, value);
}

export function contentMatchesType(
  edges: FileEdges,
  type: FileContentType,
): boolean {
  return FILE_TYPES[type].matches(edges);
}

export function extensionsForType(
  type: FileContentType,
): readonly [string, ...string[]] {
  return FILE_TYPES[type].extensions;
}
