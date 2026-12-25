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

const decodeEscapes = (raw: string): string =>
  raw.includes("_x")
    ? raw.replaceAll(ESCAPE, (_escape, digits: string) =>
        String.fromCodePoint(Number.parseInt(digits, 16)),
      )
    : raw;

function storable(text: string): string {
  if (text.includes("\0") || HALF_CHARACTER.test(text)) {
    throw new WorkbookStopError("encoding_unknown");
  }

  return text;
}

export const unescapeText = (raw: string): string =>
  storable(decodeEscapes(raw));

export function createTextReader(bounds: WorkbookBounds) {
  const longest = longestRawText(bounds);
  let raw = "";
  let rawLength = 0;
  let decoded = "";
  let started = false;

  const reset = (starts: boolean) => {
    raw = "";
    rawLength = 0;
    decoded = "";
    started = starts;
  };

  const endElement = () => {
    decoded += decodeEscapes(raw);
    raw = "";
  };

  return {
    start: () => {
      reset(true);
    },
    clear: () => {
      reset(false);
    },
    endElement,
    started: () => started,
    add: (piece: string) => {
      raw += piece;
      rawLength += piece.length;

      if (rawLength > longest) {
        throw new WorkbookStopError("cell_exceeded");
      }
    },
    take: (): string => {
      endElement();

      const text = storable(decoded);

      if (Buffer.byteLength(text) > bounds.maxCellBytes) {
        throw new WorkbookStopError("cell_exceeded");
      }

      return text;
    },
  };
}
