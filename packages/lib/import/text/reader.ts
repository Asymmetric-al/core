import { decodeText } from "./encoding";
import { resolveProfile } from "./profile";
import { isBlank, readRecords } from "./records";
import type {
  ImportTargetProfile,
  ImportText,
  ImportTextFileType,
  ImportTextOptions,
  ImportTextResult,
  ImportTextRow,
  ImportTextSeparator,
  ImportTextSource,
} from "./types";

export const IMPORT_TEXT_PARSER_VERSION = "1";

const SAMPLE_BYTES = 65_536;

const SEPARATORS = [",", ";", "\t"] as const;

const UNBOUNDED_SAMPLE = {
  maxSlots: Number.POSITIVE_INFINITY,
  maxCellBytes: Number.POSITIVE_INFINITY,
  maxColumns: Number.POSITIVE_INFINITY,
};

function agreement(
  content: string,
  separator: ImportTextSeparator,
  cut: boolean,
): number {
  const widths = [...readRecords(content, separator, UNBOUNDED_SAMPLE)].map(
    (record) => (record.ok ? record.value.cells.length : 0),
  );

  const complete = cut && widths.length > 1 ? widths.slice(0, -1) : widths;
  const counts = new Map<number, number>();

  for (const width of complete) {
    if (width > 1) {
      counts.set(width, (counts.get(width) ?? 0) + 1);
    }
  }

  return Math.max(0, ...counts.values()) / Math.max(1, complete.length);
}

export function proposeSeparator(
  source: ImportTextSource,
  options: {
    readonly fileType: ImportTextFileType;
    readonly encoding?: "windows-1252";
  },
): ImportTextResult<ImportTextSeparator | null> {
  const decoded = decodeText(
    source.bytes,
    options.encoding,
    Math.min(SAMPLE_BYTES, source.bytes.length),
  );

  if (decoded === null) {
    return { ok: false, code: "encoding_unknown" };
  }

  if (options.fileType === "txt") {
    return { ok: true, value: null };
  }

  const cut = source.bytes.length > SAMPLE_BYTES;

  const scores = SEPARATORS.map((separator) => ({
    separator,
    score: agreement(decoded.content, separator, cut),
  }));

  const best = Math.max(...scores.map(({ score }) => score));
  const [leader, rival] = scores.filter(({ score }) => score === best);

  return {
    ok: true,
    value:
      best > 0 && leader !== undefined && rival === undefined
        ? leader.separator
        : null,
  };
}

export function readText(
  source: ImportTextSource,
  options: ImportTextOptions,
  profile: ImportTargetProfile,
): ImportTextResult<ImportText> {
  const target = resolveProfile(profile);
  const decoded = decodeText(source.bytes, options.encoding);

  if (decoded === null) {
    return { ok: false, code: "encoding_unknown" };
  }

  const { separator, headerRow } = options;
  const rows: ImportTextRow[] = [];
  const filled = new Set<number>();
  let header: ImportTextRow | undefined;

  for (const result of readRecords(decoded.content, separator, target.bounds)) {
    if (!result.ok) {
      return result;
    }

    const { value: record } = result;

    if (record.ordinal === headerRow) {
      header = record;
    } else if (
      record.ordinal > headerRow &&
      !record.cells.every((cell) => isBlank(cell))
    ) {
      if (rows.length === target.bounds.maxRows) {
        return { ok: false, code: "rows_exceeded" };
      }

      rows.push(record);

      for (const [index, cell] of record.cells.entries()) {
        if (!isBlank(cell)) {
          filled.add(index);
        }
      }
    }
  }

  if (
    header === undefined ||
    header.malformedColumns.length > 0 ||
    header.cells.every((cell) => isBlank(cell))
  ) {
    return { ok: false, code: "columns_unresolved" };
  }

  return {
    ok: true,
    value: {
      parserVersion: IMPORT_TEXT_PARSER_VERSION,
      sourceRef: source.sourceRef,
      sourceDigest: source.sourceDigest,
      encoding: decoded.encoding,
      separator,
      headerRow,
      target,
      columns: header.cells.map((cell, index) => ({
        ordinal: index + 1,
        header: cell,
        empty: !filled.has(index),
      })),
      rows,
    },
  };
}
