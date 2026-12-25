import { crc32, inflateRawSync } from "node:zlib";

import { JSDOM } from "jsdom";
import { expect } from "vitest";

import { writeWorkbook } from "@asym/lib/xlsx";
import type { WorkbookSheet } from "@asym/lib/xlsx";

export const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

export const FIRST_SHEET = "xl/worksheets/sheet1.xml";
export const LAST_ROW = 1_048_576;
export const LONGEST_CELL = 32_767;

const { DOMParser } = new JSDOM("").window;

export function sheet(
  headers: readonly string[],
  rows: WorkbookSheet["rows"] = [],
  name = "Sheet 1",
): WorkbookSheet {
  return { name, columns: headers.map((header) => ({ header })), rows };
}

export async function collect(
  stream: AsyncIterable<Uint8Array>,
): Promise<Buffer> {
  const parts: Uint8Array[] = [];

  for await (const part of stream) {
    parts.push(part);
  }

  return Buffer.concat(parts);
}

export interface Collected {
  readonly bytes: Buffer;
  readonly error: unknown;
}

export async function collectUntilFailure(
  stream: AsyncIterable<Uint8Array>,
): Promise<Collected> {
  const parts: Uint8Array[] = [];

  try {
    for await (const part of stream) {
      parts.push(part);
    }
  } catch (error) {
    return { bytes: Buffer.concat(parts), error };
  }

  throw new Error("The workbook was completed");
}

interface PackageEntry {
  readonly path: string;
  readonly text: string;
  readonly stamp: number;
}

function openEntry(bytes: Buffer, at: number): PackageEntry & { next: number } {
  expect(bytes.readUInt32LE(at)).toBe(0x02_01_4b_50);

  const compressedSize = bytes.readUInt32LE(at + 20);
  const nameLength = bytes.readUInt16LE(at + 28);
  const extraLength = bytes.readUInt16LE(at + 30);
  const commentLength = bytes.readUInt16LE(at + 32);
  const local = bytes.readUInt32LE(at + 42);
  const name = bytes.subarray(at + 46, at + 46 + nameLength);

  expect(extraLength + commentLength).toBe(0);
  expect(bytes.readUInt32LE(local)).toBe(0x04_03_4b_50);
  expect(bytes.subarray(local + 4, local + 14)).toEqual(
    bytes.subarray(at + 6, at + 16),
  );
  expect(bytes.readUInt16LE(local + 28)).toBe(0);
  expect(bytes.subarray(local + 30, local + 30 + nameLength)).toEqual(name);

  const start = local + 30 + nameLength;
  const end = start + compressedSize;
  const content = inflateRawSync(bytes.subarray(start, end));

  expect(bytes.readUInt32LE(end)).toBe(0x08_07_4b_50);
  expect(bytes.subarray(end + 4, end + 16)).toEqual(
    bytes.subarray(at + 16, at + 28),
  );
  expect(bytes.readUInt32LE(at + 16)).toBe(crc32(content));
  expect(bytes.readUInt32LE(at + 24)).toBe(content.length);

  return {
    path: name.toString("utf-8"),
    text: new TextDecoder("utf-8", { fatal: true }).decode(content),
    stamp: bytes.readUInt32LE(at + 12),
    next: at + 46 + nameLength,
  };
}

export function inspectPackage(bytes: Buffer): readonly PackageEntry[] {
  const end = bytes.length - 22;

  if (end < 0 || bytes.readUInt32LE(end) !== 0x06_05_4b_50) {
    throw new Error("No end of central directory");
  }

  const count = bytes.readUInt16LE(end + 10);
  const entries: PackageEntry[] = [];
  let at = bytes.readUInt32LE(end + 16);

  expect(at + bytes.readUInt32LE(end + 12)).toBe(end);

  for (let index = 0; index < count; index += 1) {
    const { next, ...entry } = openEntry(bytes, at);

    entries.push(entry);
    at = next;
  }

  expect(at).toBe(end);

  return entries;
}

export function parseXml(text: string): Element {
  const { documentElement } = new DOMParser().parseFromString(
    text,
    "application/xml",
  );

  expect(documentElement.querySelectorAll("parsererror")).toHaveLength(0);

  return documentElement;
}

export const childNames = (element: Element | undefined): string[] =>
  [...(element?.children ?? [])].map((child) => child.localName);

export const attributesOf = (
  element: Element | null | undefined,
): Record<string, string> =>
  Object.fromEntries(
    [...(element?.attributes ?? [])].map(({ name, value }) => [name, value]),
  );

export const elements = (root: Element, name: string): Element[] => [
  ...root.querySelectorAll(name),
];

const decodeText = (stored: string) =>
  stored.replaceAll(/_x([0-9A-Fa-f]{4})_/g, (_escape, digits: string) =>
    String.fromCodePoint(Number.parseInt(digits, 16)),
  );

export interface InspectedCell {
  readonly type: string | null;
  readonly numberFormat: string | undefined;
  readonly quotePrefix: boolean;
  readonly stored: string;
  readonly value: string;
}

export interface Workbook {
  readonly bytes: Buffer;
  readonly entries: readonly PackageEntry[];
  readonly part: (path: string) => Element;
  readonly cells: (path?: string) => ReadonlyMap<string, InspectedCell>;
}

export function inspect(bytes: Buffer): Workbook {
  const entries = inspectPackage(bytes);

  const textOf = (path: string) => {
    const entry = entries.find((candidate) => candidate.path === path);

    if (entry === undefined) {
      throw new Error(`No part ${path}`);
    }

    return entry.text;
  };

  const formats = () =>
    elements(parseXml(textOf("xl/styles.xml")), "cellXfs")
      .flatMap((list) => [...list.children])
      .map((format) => attributesOf(format));

  return {
    bytes,
    entries,
    part: (path) => parseXml(textOf(path)),
    cells: (path = FIRST_SHEET) => {
      const styles = formats();

      return new Map(
        elements(parseXml(textOf(path)), "c").map((cell) => {
          const style = styles[Number(cell.getAttribute("s"))];
          const stored = cell.textContent;

          return [
            cell.getAttribute("r") ?? "",
            {
              type: cell.getAttribute("t"),
              numberFormat: style?.numFmtId,
              quotePrefix: style?.quotePrefix === "1",
              stored,
              value: decodeText(stored),
            },
          ];
        }),
      );
    },
  };
}

export async function write(
  ...sheets: readonly WorkbookSheet[]
): Promise<Workbook> {
  return inspect(await collect(writeWorkbook(sheets)));
}
