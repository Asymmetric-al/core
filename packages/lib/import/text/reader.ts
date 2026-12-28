import { filledCells, HEADER_ROWS_OFFERED, refusedColumns } from "../cells";
import { blocksInParts, blocksOf, firstBlock } from "./blocks";
import type { TextBlock } from "./blocks";
import { createDecoder } from "./encoding";
import { resolveProfile } from "./profile";
import { createRecordReader, isBlank } from "./records";
import type {
  ImportTargetProfile,
  ImportText,
  ImportTextEncoding,
  ImportTextFailure,
  ImportTextFileType,
  ImportTextGroup,
  ImportTextOptions,
  ImportTextPartOptions,
  ImportTextPartsSource,
  ImportTextResult,
  ImportTextRow,
  ImportTextSeparator,
  ImportTextSource,
  ImportTextSummary,
} from "./types";
import { IMPORT_TEXT_PARSER_VERSION } from "./versions";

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
  const widths = [
    ...createRecordReader(separator, UNBOUNDED_SAMPLE)(content, true),
  ].map((record) => (record.ok ? record.value.cells.length : 0));

  const complete = cut && widths.length > 1 ? widths.slice(0, -1) : widths;
  const counts = new Map<number, number>();

  for (const width of complete) {
    if (width > 1) {
      counts.set(width, (counts.get(width) ?? 0) + 1);
    }
  }

  return Math.max(0, ...counts.values()) / Math.max(1, complete.length);
}

interface SeparatorOptions {
  readonly fileType: ImportTextFileType;
  readonly encoding?: "windows-1252" | undefined;
}

function proposeFrom(
  sample: TextBlock,
  options: SeparatorOptions,
): ImportTextResult<ImportTextSeparator | null> {
  const decoded = createDecoder(options.encoding)(sample);

  if (decoded === null) {
    return { ok: false, code: "encoding_unknown" };
  }

  if (options.fileType === "txt") {
    return { ok: true, value: null };
  }

  const scores = SEPARATORS.map((separator) => ({
    separator,
    score: agreement(decoded.content, separator, !sample.last),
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

export function proposeSeparator(
  source: ImportTextSource,
  options: SeparatorOptions,
): ImportTextResult<ImportTextSeparator | null> {
  return proposeFrom(firstBlock(source.bytes), options);
}

export async function proposeSeparatorInParts(
  source: Pick<ImportTextPartsSource, "parts">,
  options: SeparatorOptions,
): Promise<ImportTextResult<ImportTextSeparator | null>> {
  const blocks = blocksInParts(source.parts);
  const first = await blocks.next();

  await blocks.return();

  return proposeFrom(
    first.done === true ? firstBlock(new Uint8Array()) : first.value,
    options,
  );
}

export async function readFirstRows(
  source: Pick<ImportTextPartsSource, "parts"> & {
    readonly sizeBytes?: number;
  },
  { separator, encoding }: Omit<ImportTextOptions, "headerRow">,
  profile: ImportTargetProfile,
  lastRow = Number.POSITIVE_INFINITY,
): Promise<ImportTextResult<readonly ImportTextRow[]>> {
  const { bounds } = resolveProfile(profile);
  const readRecords = createRecordReader(separator, bounds);
  const decode = createDecoder(encoding);
  const rows: ImportTextRow[] = [];

  const rowLimit =
    bounds.maxRowBytes ?? bounds.maxColumns * bounds.maxCellBytes;

  const scanLimit = rowLimit + bounds.maxColumns;
  let unread = source.sizeBytes ?? scanLimit;

  for await (const block of blocksInParts(source.parts)) {
    const decoded = decode(block);

    if (decoded === null) {
      return { ok: false, code: "encoding_unknown" };
    }

    for (const record of readRecords(decoded.content, block.last)) {
      if (!record.ok) {
        return record;
      }

      if (!record.value.cells.every((cell) => isBlank(cell))) {
        rows.push(record.value);

        if (source.sizeBytes === undefined) {
          unread = scanLimit;
        }
      }

      if (
        rows.length === HEADER_ROWS_OFFERED ||
        record.value.ordinal >= lastRow
      ) {
        return { ok: true, value: rows };
      }
    }

    if (
      block.last ||
      (unread <= 0 && rows.length > 0 && source.sizeBytes === undefined) ||
      (bounds.maxRowBytes === undefined && source.sizeBytes === undefined)
    ) {
      return { ok: true, value: rows };
    }

    if (unread <= 0) {
      return { ok: false, code: "row_exceeded" };
    }

    unread -=
      source.sizeBytes === undefined
        ? decoded.content.replaceAll('"', "").length
        : block.bytes.length;
  }

  return { ok: true, value: rows };
}

export function* readRowsInOrder(
  source: Pick<ImportTextSource, "bytes">,
  { separator, encoding }: Omit<ImportTextOptions, "headerRow">,
  profile: ImportTargetProfile,
): Generator<ImportTextResult<ImportTextRow>, void> {
  const readRecords = createRecordReader(
    separator,
    resolveProfile(profile).bounds,
  );

  const decode = createDecoder(encoding);

  for (const block of blocksOf(source.bytes)) {
    const decoded = decode(block);

    if (decoded === null) {
      yield { ok: false, code: "encoding_unknown" };

      return;
    }

    for (const record of readRecords(decoded.content, block.last)) {
      yield record;

      if (!record.ok) {
        return;
      }
    }
  }
}

export const headedColumns = (
  names: readonly string[],
  above: readonly (readonly string[])[],
  isFilled: (column: number) => boolean,
): ImportTextSummary["columns"] =>
  refusedColumns(names, above).map((refused, index) => {
    const header = names[index] ?? "";
    const ordinal = index + 1;
    const empty = !isFilled(ordinal);

    const isRefused =
      refused !== undefined &&
      !(refused.because === "around" && isBlank(header) && empty);

    return { ordinal, header, empty, ...(isRefused && { refused }) };
  });

type CollectedRows = Omit<
  ImportTextSummary,
  "parserVersion" | "encoding" | "separator"
>;

type PartsOptions = Omit<ImportTextPartOptions, "headerRow"> & {
  readonly headerRow: number | "discover";
};

export function createRowCollector<Row extends ImportTextRow>(
  requested: PartsOptions["headerRow"],
  target: ImportTargetProfile,
  {
    findingHeader = false,
  }: { readonly findingHeader?: boolean | undefined } = {},
) {
  const headerRow = requested === "discover" ? 0 : requested;

  const maxRows =
    target.bounds.maxRows +
    (requested === "discover" || (findingHeader && headerRow === 0)
      ? HEADER_ROWS_OFFERED
      : 0);

  const filled = new Set<number>();
  const above: (readonly string[])[] = [];
  let header: ImportTextRow | undefined;
  let rowCount = 0;
  let widest = 0;

  const headerFails = () =>
    headerRow !== 0 &&
    header !== undefined &&
    (header.malformedColumns.length > 0 ||
      header.cells.every((cell) => isBlank(cell)));

  return {
    headerFails,
    read(records: Iterable<ImportTextResult<Row>>): ImportTextResult<Row[]> {
      const rows: Row[] = [];

      for (const result of records) {
        if (!result.ok) {
          return result;
        }

        const { value: record } = result;

        if (record.ordinal === headerRow) {
          header = record;
          continue;
        }

        if (record.ordinal < headerRow) {
          if (
            above.length < HEADER_ROWS_OFFERED &&
            filledCells(record.cells) > 0
          ) {
            above.push(record.cells);
          }

          continue;
        }

        header ??= { ordinal: headerRow, cells: [], malformedColumns: [] };

        if (!record.cells.every((cell) => isBlank(cell))) {
          if (rowCount === maxRows) {
            return { ok: false, code: "rows_exceeded" };
          }

          rowCount += 1;
          widest = Math.max(widest, record.cells.length);
          rows.push(record);

          for (const [index, cell] of record.cells.entries()) {
            if (!isBlank(cell)) {
              filled.add(index);
            }
          }
        }
      }

      return { ok: true, value: rows };
    },
    finish<Facts>(
      { sourceRef, sourceDigest }: Omit<ImportTextSource, "bytes">,
      facts: Facts,
    ): ImportTextResult<Facts & CollectedRows> {
      if (header === undefined || headerFails()) {
        return { ok: false, code: "columns_unresolved" };
      }

      const names =
        headerRow === 0
          ? Array.from({ length: widest }, () => "")
          : header.cells;

      return {
        ok: true,
        value: {
          ...facts,
          sourceRef,
          sourceDigest,
          headerRow,
          target,
          columns: headedColumns(names, above, (column) =>
            filled.has(column - 1),
          ),
          rowCount,
        },
      };
    },
  };
}

function createRowReader(
  { separator, headerRow, findingHeader }: PartsOptions,
  target: ImportTargetProfile,
) {
  const readRecords = createRecordReader(separator, target.bounds);
  const collector = createRowCollector(headerRow, target, { findingHeader });

  return {
    headerFails: collector.headerFails,
    read: (content: string, last: boolean) =>
      collector.read(readRecords(content, last)),
    finish: (
      source: Omit<ImportTextSource, "bytes">,
      encoding: ImportTextEncoding,
    ): ImportTextResult<ImportTextSummary> =>
      collector.finish(source, {
        parserVersion: IMPORT_TEXT_PARSER_VERSION,
        encoding,
        separator,
      }),
  };
}

export function readText(
  source: ImportTextSource,
  options: ImportTextOptions,
  profile: ImportTargetProfile,
): ImportTextResult<ImportText> {
  const reader = createRowReader(options, resolveProfile(profile));
  const decode = createDecoder(options.encoding);
  const groups: ImportTextRow[][] = [];
  let encoding: ImportTextEncoding = "utf-8";
  let refusal: ImportTextFailure | null = null;

  for (const block of blocksOf(source.bytes)) {
    const decoded = decode(block);

    if (decoded === null) {
      return { ok: false, code: "encoding_unknown" };
    }

    ({ encoding } = decoded);

    if (refusal === null) {
      const group = reader.read(decoded.content, block.last);

      if (group.ok) {
        groups.push(group.value);
      } else {
        refusal = group;
      }
    }
  }

  const summary = refusal ?? reader.finish(source, encoding);

  if (!summary.ok) {
    return summary;
  }

  const { rowCount: _rowCount, ...text } = summary.value;

  return { ok: true, value: { ...text, rows: groups.flat() } };
}

async function* readGroups(
  source: ImportTextPartsSource,
  options: PartsOptions,
  target: ImportTargetProfile,
): AsyncGenerator<ImportTextResult<ImportTextGroup>, void> {
  const reader = createRowReader(options, target);
  const decode = createDecoder(options.encoding);

  for await (const block of blocksInParts(source.parts)) {
    const decoded = decode(block);

    if (decoded === null) {
      yield { ok: false, code: "encoding_unknown" };

      return;
    }

    const group = reader.read(decoded.content, block.last);

    if (!group.ok) {
      yield group;

      return;
    }

    if (reader.headerFails()) {
      yield { ok: false, code: "columns_unresolved" };

      return;
    }

    if (group.value.length > 0) {
      yield { ok: true, value: { kind: "rows", rows: group.value } };
    }

    if (block.last) {
      const summary = reader.finish(source, decoded.encoding);

      yield summary.ok
        ? { ok: true, value: { kind: "end", text: summary.value } }
        : summary;
    }
  }
}

export function readTextInParts(
  source: ImportTextPartsSource,
  options: PartsOptions,
  profile: ImportTargetProfile,
): AsyncGenerator<ImportTextResult<ImportTextGroup>, void> {
  return readGroups(source, options, resolveProfile(profile));
}
