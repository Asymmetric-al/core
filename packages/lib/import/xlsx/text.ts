import type { WorkbookBounds } from "./bounds";
import { WorkbookStopError } from "./stop";

const SHORTEST_SHARED_SLICE = 13;

const RAW_LENGTH_PER_BYTE = 8;

const HALF_CHARACTER = /\p{Cs}/u;

const ESCAPE = /_x([0-9A-Fa-f]{4})_/gu;

export const longestRawText = ({ maxCellBytes }: WorkbookBounds) =>
  maxCellBytes * RAW_LENGTH_PER_BYTE;

export const detached = (text: string) =>
  text.length < SHORTEST_SHARED_SLICE ? text : Buffer.from(text).toString();

export function unescapeText(raw: string): string {
  if (!raw.includes("_x")) {
    return raw;
  }

  const text = raw.replaceAll(ESCAPE, (_escape, digits: string) =>
    String.fromCodePoint(Number.parseInt(digits, 16)),
  );

  if (text.includes("\0") || HALF_CHARACTER.test(text)) {
    throw new WorkbookStopError("encoding_unknown");
  }

  return text;
}

export function createTextReader(bounds: WorkbookBounds) {
  const longest = longestRawText(bounds);
  let raw = "";
  let started = false;

  return {
    start: () => {
      raw = "";
      started = true;
    },
    clear: () => {
      raw = "";
      started = false;
    },
    started: () => started,
    add: (piece: string) => {
      raw += piece;

      if (raw.length > longest) {
        throw new WorkbookStopError("cell_exceeded");
      }
    },
    take: (): string => {
      const text = unescapeText(raw);

      if (Buffer.byteLength(text) > bounds.maxCellBytes) {
        throw new WorkbookStopError("cell_exceeded");
      }

      return text;
    },
  };
}
