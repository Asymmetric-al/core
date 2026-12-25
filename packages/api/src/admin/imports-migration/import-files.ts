import { createHash } from "node:crypto";

import {
  createColumnsReader,
  filledCells,
  HEADER_ROWS_OFFERED,
  hideLongNumbers,
  holdsIdentifier,
  keptHeadings,
  withoutExamples,
} from "@asym/lib/import/cells";
import type { ColumnFindings } from "@asym/lib/import/cells";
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
  ImportTextOptions,
  ImportTextResult,
  ImportTextSeparator,
  ImportTextSummary,
} from "@asym/lib/import/text";

import { readAs } from "./column-use";
import type { FileFacts, StoredFile } from "./import-file-records";
import type {
  ImportOwners,
  PeopleField,
  PeopleFieldCatalog,
  SealedFile,
} from "./import-owners";
import type { ImportMapping } from "./import-records";
import { columnName } from "./import-words";
import type { OutcomeCode } from "./outcome-codes";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";

export const PROFILE = "staff-import";

const READER_CODES = {
  encoding_unknown: "file_not_readable",
  rows_exceeded: "file_over_limits",
  slots_exceeded: "file_over_limits",
  cell_exceeded: "file_over_limits",
  columns_exceeded: "file_over_limits",
  row_exceeded: "file_over_limits",
  columns_unresolved: "columns_not_confirmed",
  review_stale: "changed_elsewhere",
} as const satisfies Readonly<Record<ImportTextErrorCode, OutcomeCode>>;

export const readerRefusal = (code: ImportTextErrorCode): Refused =>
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
    readonly sourceDigest: string;
    readonly parts: AsyncIterable<Uint8Array>;
  };
  readonly isChanged: () => boolean;
}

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

  return refuse(
    check.code === "file_too_large"
      ? "file_too_large"
      : "file_type_not_readable",
  );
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

export async function openCleanFile(
  { custody }: Pick<ImportOwners, "custody">,
  stored: StoredFile | undefined,
  fields: readonly PeopleField[],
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
  );

  if ("outcome" in taken) {
    return taken;
  }

  let changed = false;

  return {
    digest: verdict.digest,
    accepted: taken,
    stored,
    source: () => ({
      sourceRef: stored.id,
      sourceDigest: verdict.digest,
      parts: comparedParts(custody.read(held), stored, () => {
        changed = true;
      }),
    }),
    isChanged: () => changed,
  };
}

const readFrom = (
  accepted: ImportFileAccepted,
  source: CleanFile["source"],
  options: ImportTextOptions,
) => readTextInParts(source(), options, accepted.target);

export const chosenEncoding = ({
  encoding,
}: Pick<StoredFile, "encoding">): ImportTextOptions["encoding"] =>
  encoding === "windows-1252" ? encoding : undefined;

async function inItsEncoding<Value>(
  { stored, isChanged }: CleanFile,
  read: (
    encoding: ImportTextOptions["encoding"],
  ) => Promise<ImportTextResult<Value>>,
): Promise<ImportTextResult<Value>> {
  const known = chosenEncoding(stored);
  const first = await read(known);

  return known === undefined &&
    !first.ok &&
    first.code === "encoding_unknown" &&
    !isChanged()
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
  { accepted, source }: CleanFile,
  separator: ImportTextSeparator,
  encoding: ImportTextOptions["encoding"],
): Promise<ImportTextResult<FileFacts>> {
  const columnEnds: number[] = [];
  const samples = new Set<string>();

  for await (const group of readFrom(accepted, source, {
    separator,
    headerRow: 0,
    encoding,
  })) {
    if (!group.ok) {
      return group;
    }

    if (group.value.kind === "end") {
      const { rowCount, encoding: read } = group.value.text;

      return {
        ok: true,
        value: {
          separator,
          encoding: read,
          rowCount,
          columnEnds,
          samples: [...samples],
        },
      };
    }

    for (const { ordinal, cells } of group.value.rows) {
      for (const [index, cell] of cells.entries()) {
        if (cell.trim() === "") {
          continue;
        }

        while (columnEnds.length <= index) {
          columnEnds.push(0);
        }

        columnEnds[index] = ordinal;

        if (
          encoding !== undefined &&
          samples.size < SAMPLES &&
          LETTER_IN_QUESTION.test(cell)
        ) {
          samples.add(sampleOf(cell));
        }
      }
    }
  }

  return { ok: false, code: "encoding_unknown" };
}

async function readWith(
  file: CleanFile,
  encoding: ImportTextOptions["encoding"],
): Promise<ImportTextResult<FileFacts | null>> {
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

export async function readFacts(file: CleanFile): Promise<FileFacts | Refused> {
  const read = await inItsEncoding(
    file,
    async (encoding) => await readWith(file, encoding),
  );

  if (file.isChanged()) {
    return refuse("file_not_safe");
  }

  return read.ok
    ? (read.value ?? refuse("separator_needed"))
    : readerRefusal(read.code);
}

export function notReadYet({
  stopped,
  rowCount,
  encodingConfirmed,
}: StoredFile): Refused | undefined {
  if (stopped !== undefined) {
    return refuse(stopped);
  }

  if (rowCount === undefined) {
    return refuse("file_being_checked");
  }

  return encodingConfirmed ? undefined : refuse("letters_not_confirmed");
}

export interface ReadColumns {
  readonly rowCount: number;
  readonly columns: readonly (ImportTextSummary["columns"][number] & {
    readonly keptHeader: string;
    readonly found: ColumnFindings;
  })[];
}

function protectedColumns(
  { columns }: ImportTextSummary,
  foundIn: (column: number) => ColumnFindings,
  kept: readonly (string | null)[],
  isEven: boolean,
): ReadColumns["columns"] {
  const read = columns.map((column) => {
    const found = foundIn(column.ordinal);

    return {
      column,
      found,
      isProtected: column.refused !== undefined || found.doubt !== null,
    };
  });

  const isShifted = !isEven && read.some(({ isProtected }) => isProtected);

  return read.map(({ column, found, isProtected }, index) => ({
    ...column,
    keptHeader: kept[index] ?? columnName(column.ordinal),
    found: isShifted || isProtected ? withoutExamples(found) : found,
  }));
}

export async function readColumns(
  { accepted, source }: CleanFile,
  options: ImportTextOptions,
): Promise<ReadColumns | Refused> {
  const offered = await firstRows(accepted, source, options);

  if (!offered.ok) {
    return readerRefusal(offered.code);
  }

  const chosen = offered.value.findIndex(
    ({ ordinal }) => ordinal === options.headerRow,
  );

  if (chosen === -1) {
    return refuse("header_row_not_usable");
  }

  const rows = offered.value.map(({ cells }) => cells);
  const [names = [], ...below] = rows.slice(chosen);

  if (
    filledCells(names) === 1 &&
    below.some((cells) => filledCells(cells) > 1)
  ) {
    return refuse("header_row_names_one_column");
  }

  const kept = keptHeadings(names, rows.slice(0, chosen));
  const findings = createColumnsReader(() => ({}));
  let isEven = true;

  for await (const group of readFrom(accepted, source, options)) {
    if (!group.ok) {
      return group.code === "columns_unresolved"
        ? refuse("header_row_not_usable")
        : readerRefusal(group.code);
    }

    if (group.value.kind === "rows") {
      findings.add(group.value.rows);
      isEven &&= group.value.rows.every(
        ({ cells, malformedColumns }) =>
          cells.length === names.length && malformedColumns.length === 0,
      );
    } else {
      const { text } = group.value;

      return text.columns.some(
        ({ header }) => holdsIdentifier(header) !== undefined,
      )
        ? refuse("header_row_not_usable")
        : {
            rowCount: text.rowCount,
            columns: protectedColumns(text, findings.found, kept, isEven),
          };
    }
  }

  return refuse("header_row_not_usable");
}

export const planFile = async (
  { accepted, source }: CleanFile,
  options: ImportTextOptions,
  review: ImportStagedPlanReview,
) => await planInParts(() => readFrom(accepted, source, options), review);

export const optionsOf = ({
  separator,
  headerRow,
  encoding,
}: Omit<ImportMapping, "version">): ImportTextOptions => ({
  separator,
  headerRow,
  encoding,
});

export const requiredKeys = ({ fields }: PeopleFieldCatalog) =>
  fields.flatMap(({ key, required }) => (required ? [key] : []));

export const reviewOf = (
  { version, columns }: ImportMapping,
  catalog: PeopleFieldCatalog,
): ImportStagedPlanReview => ({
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
  readonly rows: readonly {
    readonly row: number;
    readonly cells: readonly string[];
  }[];
}

const proposed = async (
  accepted: ImportFileAccepted,
  source: CleanFile["source"],
  encoding: ImportTextOptions["encoding"],
) =>
  await proposeSeparatorInParts(source(), {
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

  const shown = hideLongNumbers(read.value.map(({ cells }) => cells));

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

  return read.ok ? read.value : readerRefusal(read.code);
}
