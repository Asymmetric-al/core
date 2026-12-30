import { createHash } from "node:crypto";

import {
  HEADER_ROWS_OFFERED,
  hideLongNumbers,
  holdsIdentifier,
} from "@asym/lib/import/cells";
import type { OptionColumn } from "@asym/lib/import/cells";
import { checkImportFile, importProfiles } from "@asym/lib/import/profiles";
import type {
  ImportFileAccepted,
  ImportFileType,
  ImportProfiles,
} from "@asym/lib/import/profiles";
import {
  planInParts,
  proposeSeparatorInParts,
  readFirstRows,
  readTextInParts,
} from "@asym/lib/import/text";
import type {
  ImportStagedPlanReview,
  ImportTextErrorCode,
  ImportRowGroup,
  ImportTextOptions,
  ImportTextResult,
  ImportTextRow,
  ImportTextSeparator,
} from "@asym/lib/import/text";

import { readAs } from "./column-use";
import type {
  FileFacts,
  FileSheet,
  FirstRow,
  StoredFile,
} from "./import-file-records";
import type {
  ImportOwners,
  PeopleField,
  PeopleFieldCatalog,
  SealedFile,
} from "./import-owners";
import type { ImportMapping } from "./import-records";
import { listSheets, readSheet, readSheetFacts } from "./import-workbook";
import type { SheetOptions, WorkbookCode } from "./import-workbook";
import type { OutcomeCode } from "./outcome-codes";
import { readRowFacts } from "./row-facts";
import type { Read } from "./row-facts";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";

export const PROFILE = "staff-import";

type ReaderCode = ImportTextErrorCode | WorkbookCode | "first_rows_too_large";

type Keep = (() => Promise<void>) | undefined;

const READER_CODES = {
  encoding_unknown: "file_not_readable",
  first_rows_too_large: "first_rows_too_large",
  rows_exceeded: "rows_exceeded",
  slots_exceeded: "file_over_limits",
  cell_exceeded: "file_over_limits",
  columns_exceeded: "file_over_limits",
  row_exceeded: "file_over_limits",
  columns_unresolved: "columns_not_confirmed",
  review_stale: "changed_elsewhere",
  archive_damaged: "excel_file_damaged",
  archive_unsafe: "excel_file_damaged",
  archive_unsupported: "excel_format_not_readable",
  expansion_exceeded: "excel_file_unpacks_too_large",
  file_too_large: "excel_file_too_large",
  members_exceeded: "excel_file_has_too_many_parts",
  not_a_workbook: "not_an_excel_file",
  ratio_exceeded: "excel_file_packed_too_tightly",
  sheet_unknown: "changed_elsewhere",
  tables_exceeded: "file_over_limits",
  text_exceeded: "file_over_limits",
  workbook_binary: "excel_format_not_readable",
  workbook_damaged: "excel_file_damaged",
  workbook_macros: "excel_format_not_readable",
  workbook_old_or_encrypted: "excel_format_not_readable",
  workbook_strict: "excel_format_not_readable",
  xml_unsafe: "excel_file_damaged",
} as const satisfies Readonly<Record<ReaderCode, OutcomeCode>>;

export const readerRefusal = (code: ReaderCode): Refused =>
  refuse(READER_CODES[code]);

const targetFields = (fields: readonly PeopleField[]) =>
  fields.map(({ key, cardinality, kind }) => ({
    key,
    cardinality,
    kind: readAs(kind),
  }));

type AcceptedUnder = Pick<StoredFile, "profile">["profile"];

export interface CleanFile {
  readonly digest: string;
  readonly accepted: ImportFileAccepted;
  readonly stored: StoredFile;
  readonly source: () => {
    readonly sourceRef: string;
    readonly sizeBytes: number;
    readonly sourceDigest: string;
    readonly parts: AsyncIterable<Uint8Array>;
  };
  readonly bytes: () => Promise<Uint8Array | undefined>;
  readonly isChanged: () => boolean;
  readonly isWorkbook: () => boolean;
  readonly keep: Keep;
}

export type UnreadFile = Refused & {
  readonly sheets?: readonly FileSheet[] | undefined;
};

export function acceptFile(
  type: ImportFileType,
  sizeBytes: number,
  fields: readonly PeopleField[],
  under?: AcceptedUnder,
  profiles = importProfiles,
): ImportFileAccepted | Refused {
  const { id, version } = under ?? profiles.current(PROFILE);

  const profile = profiles.versions.find(
    (known) =>
      known.id === PROFILE && known.id === id && known.version === version,
  );

  if (profile?.bounds.maxRowBytes === undefined) {
    return refuse("upload_out_of_date");
  }

  const check = checkImportFile(
    profile,
    { type, sizeBytes },
    targetFields(fields),
  );

  if (check.ok) {
    return check;
  }

  if (check.code !== "file_too_large") {
    return refuse("file_type_not_readable");
  }

  return refuse(type === "xlsx" ? "excel_file_too_large" : "file_too_large");
}

export function brokenRule(
  { type, sizeBytes, profile }: StoredFile,
  profiles: ImportProfiles,
): Refused | undefined {
  if (profile.version !== profiles.current(PROFILE).version) {
    return refuse("upload_out_of_date");
  }

  const taken = acceptFile(type, sizeBytes, [], profile, profiles);

  return "outcome" in taken ? taken : undefined;
}

const UNSAFE_CODES = {
  checking: "file_being_checked",
  waiting: "file_being_checked",
  refused: "file_not_safe",
  infected: "file_infected",
} as const satisfies Readonly<Record<string, OutcomeCode>>;

export const holdsSameBytes = (
  { sizeBytes, digest, generation }: SealedFile,
  stored: StoredFile,
): boolean =>
  sizeBytes === stored.sizeBytes &&
  digest === stored.digest &&
  generation === stored.generation;

async function* comparedParts(
  parts: AsyncIterable<Uint8Array>,
  { sizeBytes, digest }: Pick<StoredFile, "sizeBytes" | "digest">,
  report: () => void,
) {
  const hash = createHash("sha256");
  let read = 0;

  for await (const part of parts) {
    hash.update(part);
    read += part.byteLength;

    if (read > sizeBytes) {
      report();

      return;
    }

    yield part;
  }

  if (read !== sizeBytes || hash.digest("hex") !== digest) {
    report();
  }
}

const SIGNATURE_BYTES = 8;

const WORKBOOK_SIGNATURES = [
  [0x50, 0x4b, 0x03, 0x04],
  [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
];

const startsAsWorkbook = (start: Uint8Array) =>
  WORKBOOK_SIGNATURES.some((signature) =>
    signature.every((byte, index) => start[index] === byte),
  );

async function* textOnly(
  parts: AsyncIterable<Uint8Array>,
  report: () => void,
): AsyncGenerator<Uint8Array, void> {
  let start: Uint8Array | undefined = new Uint8Array(0);

  for await (const part of parts) {
    if (start === undefined) {
      yield part;

      continue;
    }

    start = Buffer.concat([start, part]);

    if (start.byteLength < SIGNATURE_BYTES) {
      continue;
    }

    if (startsAsWorkbook(start)) {
      report();

      return;
    }

    yield start;

    start = undefined;
  }

  if (start !== undefined && start.byteLength > 0) {
    yield start;
  }
}

async function* keptAlive(
  parts: AsyncIterable<Uint8Array>,
  keep: Keep,
): AsyncGenerator<Uint8Array, void> {
  for await (const part of parts) {
    await keep?.();

    yield part;
  }
}

async function gathered(
  parts: AsyncIterable<Uint8Array>,
  sizeBytes: number,
): Promise<Uint8Array> {
  const whole = new Uint8Array(sizeBytes);
  let from = 0;

  for await (const part of parts) {
    whole.set(part, from);
    from += part.byteLength;
  }

  return whole;
}

export async function openCleanFile(
  { custody }: Pick<ImportOwners, "custody">,
  stored: StoredFile | undefined,
  fields: readonly PeopleField[],
  keep?: Keep,
  profiles = importProfiles,
): Promise<CleanFile | Refused> {
  if (
    stored === undefined ||
    stored.state === "receiving" ||
    stored.state === "cancelled"
  ) {
    return refuse("changed_elsewhere");
  }

  if (stored.state !== "clean") {
    return refuse(UNSAFE_CODES[stored.state]);
  }

  const held = { tenantId: stored.tenantId, fileId: stored.id };
  const verdict = await custody.verdict(held);

  if (verdict.state !== "clean") {
    return refuse(UNSAFE_CODES[verdict.state]);
  }

  if (!holdsSameBytes(verdict, stored)) {
    return refuse("file_not_safe");
  }

  const taken = acceptFile(
    stored.type,
    stored.sizeBytes,
    fields,
    stored.profile,
    profiles,
  );

  if ("outcome" in taken) {
    return taken;
  }

  let changed = false;
  let workbook = false;
  let whole: Promise<Uint8Array | undefined> | undefined;

  const compared = () =>
    comparedParts(keptAlive(custody.read(held), keep), stored, () => {
      changed = true;
    });

  const readWhole = async () => {
    const bytes = await gathered(compared(), stored.sizeBytes);

    return changed ? undefined : bytes;
  };

  return {
    digest: verdict.digest,
    accepted: taken,
    stored,
    source: () => ({
      sourceRef: stored.id,
      sizeBytes: stored.sizeBytes,
      sourceDigest: verdict.digest,
      parts: textOnly(compared(), () => {
        workbook = true;
      }),
    }),
    bytes: async () => {
      whole ??= readWhole();

      return await whole;
    },
    isChanged: () => changed,
    isWorkbook: () => workbook,
    keep,
  };
}

const readFrom = (
  accepted: ImportFileAccepted,
  source: CleanFile["source"],
  options: Parameters<typeof readTextInParts>[1],
) => readTextInParts(source(), options, accepted.target);

export const chosenEncoding = ({
  encoding,
}: Pick<StoredFile, "encoding">): ImportTextOptions["encoding"] =>
  encoding === "windows-1252" ? encoding : undefined;

async function inItsEncoding<Value, Code extends string>(
  { stored, isChanged, isWorkbook }: CleanFile,
  read: (encoding: ImportTextOptions["encoding"]) => Promise<Read<Value, Code>>,
): Promise<Read<Value, Code>> {
  const known = chosenEncoding(stored);
  const first = await read(known);

  return known === undefined &&
    !first.ok &&
    first.code === "encoding_unknown" &&
    !isChanged() &&
    !isWorkbook()
    ? await read("windows-1252")
    : first;
}

const SAMPLES = 5;
const SAMPLE_LENGTH = 80;
const LETTER_IN_QUESTION = /[^\p{ASCII}\p{Cf}\s]/u;

function sampleOf(cell: string): string {
  const from = Math.max(0, cell.search(LETTER_IN_QUESTION) - SAMPLE_LENGTH / 2);

  return cell
    .slice(from, from + SAMPLE_LENGTH)
    .replaceAll(/\s+/gu, " ")
    .trim();
}

async function readAll(
  { accepted, source, keep }: CleanFile,
  separator: ImportTextSeparator,
  encoding: ImportTextOptions["encoding"],
): Promise<Read<FileFacts, ImportTextErrorCode | "first_rows_too_large">> {
  const samples = new Map<string, string>();

  const read = await readRowFacts(
    readFrom(accepted, source, {
      separator,
      headerRow: "discover",
      encoding,
    }),
    {
      accepted,
      keep,
      seen: (cell) => {
        if (
          encoding !== undefined &&
          samples.size < SAMPLES &&
          LETTER_IN_QUESTION.test(cell)
        ) {
          samples.set(sampleOf(cell), cell);
        }
      },
    },
  );

  if (!read.ok) {
    return read;
  }

  const { end, offered, ...facts } = read.value;

  return {
    ok: true,
    value: {
      ...facts,
      separator,
      encoding: end.encoding,
      samples: hideLongNumbers([...offered, [...samples.values()]])
        .slice(-1)
        .flatMap((cells) => cells.map(sampleOf)),
    },
  };
}

async function readWith(
  file: CleanFile,
  encoding: ImportTextOptions["encoding"],
): Promise<
  Read<FileFacts | null, ImportTextErrorCode | "first_rows_too_large">
> {
  const { accepted, source, stored } = file;

  const separator =
    stored.separator === undefined
      ? await proposed(accepted, source, encoding)
      : ({ ok: true, value: stored.separator } as const);

  if (!separator.ok) {
    return separator;
  }

  return separator.value === null
    ? { ok: true, value: null }
    : await readAll(file, separator.value, encoding);
}

const onlySheet = (sheets: readonly FileSheet[]): number | undefined => {
  const [sheet, ...others] = sheets;

  return others.length === 0 && sheet?.hidden === false
    ? sheet.ordinal
    : undefined;
};

const ANOTHER_SHEET_MAY_FIT: ReadonlySet<ReaderCode> = new Set([
  "first_rows_too_large",
  "rows_exceeded",
  "slots_exceeded",
  "text_exceeded",
] as const);

async function readWorkbook({
  accepted,
  stored,
  source,
  bytes,
  keep,
}: CleanFile): Promise<FileFacts | UnreadFile> {
  const whole = await bytes();

  if (whole === undefined) {
    return refuse("file_not_safe");
  }

  const { sourceRef, sourceDigest } = source();
  const workbook = { sourceRef, sourceDigest, bytes: whole };
  const listed = await listSheets(accepted, workbook, keep);

  if (!listed.ok) {
    return readerRefusal(listed.code);
  }

  const sheets = listed.value;

  if (sheets.length === 0) {
    return refuse("nothing_to_add");
  }

  const chosen = stored.sheet ?? onlySheet(sheets);

  if (!sheets.some(({ ordinal }) => ordinal === chosen)) {
    return { ...refuse("sheet_needed"), sheets };
  }

  const sheet = chosen ?? 0;
  const read = await readSheetFacts(accepted, workbook, sheet, keep);

  if (read.ok) {
    return read.value.rowCount === 0
      ? { ...refuse("nothing_to_add"), sheets }
      : { ...read.value, sheet, sheets };
  }

  if (read.code === "columns_unresolved") {
    return { ...refuse("nothing_to_add"), sheets };
  }

  return ANOTHER_SHEET_MAY_FIT.has(read.code)
    ? { ...readerRefusal(read.code), sheets }
    : readerRefusal(read.code);
}

export async function readFacts(
  file: CleanFile,
): Promise<FileFacts | UnreadFile> {
  if (file.accepted.type === "xlsx") {
    return await readWorkbook(file);
  }

  const read = await inItsEncoding(
    file,
    async (encoding) => await readWith(file, encoding),
  );

  if (file.isWorkbook()) {
    return refuse("excel_file_named_as_text");
  }

  if (file.isChanged()) {
    return refuse("file_not_safe");
  }

  if (read.ok) {
    return read.value ?? refuse("separator_needed");
  }

  return read.code === "columns_unresolved"
    ? refuse("nothing_to_add")
    : readerRefusal(read.code);
}

export const tooManyRows = (file: CleanFile): Refused => ({
  ...refuse("rows_exceeded"),
  rowLimit: file.accepted.target.bounds.maxRows,
});

export function notReadYet(file: CleanFile): Refused | undefined {
  const { stopped, rowCount, encodingConfirmed } = file.stored;

  if (stopped === "rows_exceeded") {
    return tooManyRows(file);
  }

  if (stopped !== undefined) {
    return refuse(stopped);
  }

  if (rowCount === undefined) {
    return refuse("file_being_checked");
  }

  return encodingConfirmed ? undefined : refuse("letters_not_confirmed");
}

export async function readHeadings(
  { accepted, source, isChanged }: CleanFile,
  { headerRow, ...options }: ImportTextOptions,
  width: number,
): Promise<readonly string[] | Refused> {
  const read = await readFirstRows(
    source(),
    options,
    accepted.target,
    headerRow,
  );

  if (isChanged()) {
    return refuse("file_not_safe");
  }

  if (!read.ok) {
    return readerRefusal(read.code);
  }

  const names = read.value.find(({ ordinal }) => ordinal === headerRow)?.cells;

  return names !== undefined &&
    names.length >= width &&
    names.slice(width).every((cell) => cell.trim() === "")
    ? names
    : refuse("file_not_safe");
}

async function* sheetOf(
  { accepted, source, bytes, keep }: CleanFile,
  options: SheetOptions,
) {
  const whole = await bytes();

  if (whole === undefined) {
    yield { ok: false, code: "archive_damaged" } as const;

    return;
  }

  const { sourceRef, sourceDigest } = source();

  yield* readSheet(
    accepted,
    { sourceRef, sourceDigest, bytes: whole },
    options,
    keep,
  );
}

export interface EditedCell {
  readonly row: number;
  readonly column: number;
  readonly value: string | null;
  readonly key: string;
  readonly sourceRow: number;
  readonly revision: number;
}

type Edits = () => AsyncIterable<EditedCell>;

type ReadGroup =
  | { readonly ok: true; readonly value: ImportRowGroup }
  | { readonly ok: false; readonly code: ReaderCode };

type KeyOf = (row: ImportTextRow) => string;

const keyFor = ({ columns }: ImportMapping): KeyOf => {
  const mapping = createHash("sha256")
    .update(
      JSON.stringify(
        columns.map(({ column, field, header, rules }) => [
          column,
          field,
          header,
          rules,
        ]),
      ),
    )
    .digest("hex");

  return ({
    cells,
    malformedColumns,
    errorColumns,
    partialDates,
    paddedColumns,
  }) =>
    createHash("sha256")
      .update(mapping)
      .update(
        JSON.stringify([
          cells,
          malformedColumns,
          errorColumns ?? [],
          partialDates ?? [],
          paddedColumns ?? [],
        ]),
      )
      .digest("hex");
};

async function replacementEdits(
  groups: AsyncIterable<ReadGroup>,
  edits: Edits,
  keyOf: KeyOf,
) {
  const byKey = new Map<string, EditedCell[] | null>();

  for await (const edit of edits()) {
    const found = byKey.get(edit.key);

    if (found === undefined) {
      byKey.set(edit.key, [edit]);
    } else if (found?.[0]?.row === edit.row) {
      found.push(edit);
    } else {
      byKey.set(edit.key, null);
    }
  }

  const positions = new Map<string, number>();

  for await (const group of groups) {
    if (!group.ok) {
      return group;
    }

    if (group.value.kind === "rows") {
      for (const row of group.value.rows) {
        const key = keyOf(row);

        if (byKey.get(key)) {
          positions.set(key, positions.has(key) ? 0 : row.ordinal);
        }
      }
    }
  }

  const matching = [...positions]
    .flatMap(([key, row]) =>
      row ? (byKey.get(key) ?? []).map((edit) => ({ ...edit, row })) : [],
    )
    .sort((a, b) => a.row - b.row || a.column - b.column);

  return { ok: true as const, matching };
}

async function* correctedRows(
  groups: AsyncIterable<ReadGroup>,
  keyOf: KeyOf,
  edits?: Edits,
): AsyncGenerator<ReadGroup, void> {
  const stream = edits?.()[Symbol.asyncIterator]();

  try {
    let next = await stream?.next();

    for await (const group of groups) {
      if (!group.ok || group.value.kind === "end") {
        yield group.ok && next && !next.done
          ? { ok: false, code: "review_stale" }
          : group;

        return;
      }

      const rows: ImportTextRow[] = [];

      for (const row of group.value.rows) {
        const key = keyOf(row);

        if (!next || next.done || next.value.row > row.ordinal) {
          rows.push({ ...row, correction: { key } });
          continue;
        }

        const cells = [...row.cells];
        const applied: { row: number; column: number; revision: number }[] = [];
        let excluded = false;

        while (next && !next.done && next.value.row <= row.ordinal) {
          const edit = next.value;

          if (edit.row !== row.ordinal || edit.key !== key) {
            yield { ok: false, code: "review_stale" };

            return;
          }

          next = await stream?.next();

          if (!edit.column) {
            excluded = true;
            continue;
          }

          if (
            edit.value === null ||
            holdsIdentifier(edit.value) !== undefined
          ) {
            yield { ok: false, code: "review_stale" };

            return;
          }

          while (cells.length < edit.column) {
            cells.push("");
          }

          cells[edit.column - 1] = edit.value;
          applied.push({
            row: edit.sourceRow,
            column: edit.column,
            revision: edit.revision,
          });
        }

        const unchanged = (column: number) =>
          (cells[column - 1] ?? "") === (row.cells[column - 1] ?? "");

        rows.push({
          ...row,
          cells,
          errorColumns: row.errorColumns?.filter(unchanged),
          paddedColumns: row.paddedColumns?.filter(unchanged),
          partialDates: row.partialDates?.filter(unchanged),
          correction: {
            key,
            ...(applied.length && { applied }),
            ...(excluded && { excluded }),
          },
        });
      }

      yield { ok: true, value: { kind: "rows", rows } };
    }
  } finally {
    await stream?.return?.();
  }
}

export const planFile = async (
  file: CleanFile,
  mapping: ImportMapping,
  review: ImportStagedPlanReview,
  edits?: Edits,
  replacement = false,
) => {
  const { headerRow, sheet, separator, encoding } = mapping;

  const read = () =>
    sheet === undefined
      ? readFrom(file.accepted, file.source, {
          separator,
          headerRow,
          encoding,
        })
      : sheetOf(file, { sheet: sheet.ordinal, headerRow });

  const keyOf = keyFor(mapping);
  let active = edits;

  if (edits && replacement) {
    const result = await replacementEdits(read(), edits, keyOf);

    if (!result.ok) {
      return result;
    }

    const { matching } = result;

    const carried = async function* carried() {
      yield* matching;
    };

    active = matching.length ? carried : undefined;
  }

  const checked = await planInParts<ReaderCode>(
    () => correctedRows(read(), keyOf, active),
    review,
  );

  return { ...checked, hasEdits: active !== undefined };
};

export const requiredKeys = ({ fields }: PeopleFieldCatalog) =>
  fields.flatMap(({ key, required }) => (required ? [key] : []));

export const reviewOf = (
  {
    version,
    columns,
  }: Pick<ImportMapping, "version"> & {
    readonly columns: ImportStagedPlanReview["mapping"]["columns"];
  },
  catalog: PeopleFieldCatalog,
  options: readonly Omit<OptionColumn, "optionIds">[] = [],
): ImportStagedPlanReview => ({
  includeFileCells: true,
  optionColumns: options.map((option) => {
    const field = catalog.fields.find(
      ({ key, kind }) => key === option.field && kind === "option",
    );

    return {
      ...option,
      optionIds: field?.options?.choices.map(({ id }) => id) ?? [],
    };
  }),
  mapping: {
    version: `${version}`,
    columns: columns.map(({ column, field, rules }) => ({
      column,
      field,
      rules,
    })),
  },
  requiredFields: requiredKeys(catalog),
  revisions: {
    catalog: catalog.catalogRevision,
    policy: catalog.policyRevision,
  },
});

export interface FileStart {
  readonly separator: ImportTextSeparator | null;
  readonly rows: readonly FirstRow[];
}

export const holdsSheets = ({ accepted }: CleanFile): boolean =>
  accepted.type === "xlsx";

const proposed = async (
  accepted: ImportFileAccepted,
  source: CleanFile["source"],
  encoding: ImportTextOptions["encoding"],
): Promise<ImportTextResult<ImportTextSeparator | null>> =>
  accepted.type === "xlsx" || accepted.type === "zip"
    ? { ok: true, value: null }
    : await proposeSeparatorInParts(source(), {
        fileType: accepted.type,
        encoding,
      });

const firstRows = async (
  accepted: ImportFileAccepted,
  source: CleanFile["source"],
  options: Omit<ImportTextOptions, "headerRow">,
) => {
  const read = await readFirstRows(source(), options, accepted.target);

  return read.ok
    ? ({ ok: true, value: read.value.slice(0, HEADER_ROWS_OFFERED) } as const)
    : read;
};

function activeStartColumns(
  rows: readonly ImportTextRow[],
  columnEnds: readonly number[] | undefined,
): readonly number[] {
  if (columnEnds !== undefined) {
    const active: number[] = [];

    for (const [index, end] of columnEnds.entries()) {
      if (end > 0) {
        active.push(index);
      }
    }

    return active;
  }

  const seen = new Set<number>();

  for (const { cells } of rows) {
    for (const [index, cell] of cells.entries()) {
      if (cell.trim() !== "") {
        seen.add(index);
      }
    }
  }

  return [...seen].sort((left, right) => left - right);
}

async function readStart(
  { accepted, source, stored }: CleanFile,
  asked: ImportTextSeparator | undefined,
  encoding: ImportTextOptions["encoding"],
): Promise<ImportTextResult<FileStart>> {
  const separator = asked ?? stored.separator;

  const proposal =
    separator === undefined
      ? await proposed(accepted, source, encoding)
      : ({ ok: true, value: separator } as const);

  if (!proposal.ok) {
    return proposal;
  }

  if (proposal.value === null) {
    return { ok: true, value: { separator: null, rows: [] } };
  }

  const read = await firstRows(accepted, source, {
    separator: proposal.value,
    encoding,
  });

  if (!read.ok) {
    return read;
  }

  const active = activeStartColumns(
    read.value,
    proposal.value === stored.separator ? stored.columnEnds : undefined,
  );

  const shown = hideLongNumbers(
    read.value.map(({ cells }) => {
      const kept: string[] = [];

      for (const index of active) {
        if (index >= cells.length) {
          break;
        }

        kept.push(cells[index] ?? "");
      }

      return kept;
    }),
  );

  return {
    ok: true,
    value: {
      separator: proposal.value,
      rows: read.value.map(({ ordinal }, place) => ({
        row: ordinal,
        cells: shown[place] ?? [],
      })),
    },
  };
}

export async function readFileStart(
  file: CleanFile,
  asked: ImportTextSeparator | undefined,
): Promise<FileStart | Refused> {
  const read = await inItsEncoding(
    file,
    async (encoding) => await readStart(file, asked, encoding),
  );

  if (file.isChanged()) {
    return refuse("file_not_safe");
  }

  if (file.isWorkbook()) {
    return refuse("excel_file_named_as_text");
  }

  return read.ok ? read.value : readerRefusal(read.code);
}
