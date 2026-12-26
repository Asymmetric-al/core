import {
  createColumnsReader,
  filledCells,
  HEADER_ROWS_OFFERED,
  holdsIdentifier,
  hideLongNumbers,
  keptHeadings,
  withoutExamples,
} from "@asym/lib/import/cells";
import type { ColumnFindings } from "@asym/lib/import/cells";
import { checkImportFile, importProfiles } from "@asym/lib/import/profiles";
import type {
  ImportFileAccepted,
  ImportFileType,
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
  ImportTextRow,
  ImportTextGroup,
  ImportTextResult,
  ImportTextOptions,
  ImportTextSeparator,
  ImportTextSummary,
} from "@asym/lib/import/text";

import type {
  ImportOwners,
  PeopleField,
  PeopleFieldCatalog,
} from "./import-owners";
import type { ImportMapping, ImportRecord } from "./import-records";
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
  columns_unresolved: "columns_not_confirmed",
  review_stale: "changed_elsewhere",
} as const satisfies Readonly<Record<ImportTextErrorCode, OutcomeCode>>;

export const readerRefusal = (code: ImportTextErrorCode): Refused =>
  refuse(READER_CODES[code]);

const targetFields = (fields: readonly PeopleField[]) =>
  fields.map(({ key, cardinality, kind }) => ({ key, cardinality, kind }));

export interface CleanFile {
  readonly digest: string;
  readonly accepted: ImportFileAccepted;
  readonly source: () => {
    readonly sourceRef: string;
    readonly sourceDigest: string;
    readonly parts: AsyncIterable<Uint8Array>;
  };
}

export function acceptFile(
  type: ImportFileType,
  sizeBytes: number,
  fields: readonly PeopleField[],
): ImportFileAccepted | Refused {
  const check = checkImportFile(
    importProfiles.current(PROFILE),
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

async function* keptAlive(
  parts: AsyncIterable<Uint8Array>,
  keep: () => Promise<void>,
) {
  for await (const part of parts) {
    await keep();

    yield part;
  }
}

export async function openCleanFile(
  { custody }: Pick<ImportOwners, "custody">,
  { tenantId, file }: Pick<ImportRecord, "tenantId" | "file">,
  fields: readonly PeopleField[],
  keep?: () => Promise<void>,
): Promise<CleanFile | Refused> {
  if (file === undefined) {
    return refuse("changed_elsewhere");
  }

  const held = { tenantId, fileId: file.id };
  const verdict = await custody.verdict(held);

  if (verdict.state !== "clean") {
    return refuse(
      verdict.state === "checking" ? "file_being_checked" : "file_not_safe",
    );
  }

  const taken = acceptFile(file.type, verdict.sizeBytes, fields);

  return "outcome" in taken
    ? taken
    : {
        digest: verdict.digest,
        accepted: taken,
        source: () => {
          const parts = custody.read(held);

          return {
            sourceRef: file.id,
            sourceDigest: verdict.digest,
            parts: keep ? keptAlive(parts, keep) : parts,
          };
        },
      };
}

const readFrom = (
  accepted: ImportFileAccepted,
  source: CleanFile["source"],
  options: ImportTextOptions,
) => readTextInParts(source(), options, accepted.target);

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

const firstRows = async (
  accepted: ImportFileAccepted,
  source: CleanFile["source"],
  options: Omit<ImportTextOptions, "headerRow">,
) => {
  const read = await readFirstRows(source(), options, accepted.target);

  return read.ok ? read.value.slice(0, HEADER_ROWS_OFFERED) : read;
};

export async function readColumns(
  { accepted, source }: CleanFile,
  options: ImportTextOptions,
): Promise<ReadColumns | Refused> {
  const offered = await firstRows(accepted, source, options);

  if ("ok" in offered) {
    return readerRefusal(offered.code);
  }

  const chosen = offered.findIndex(
    ({ ordinal }) => ordinal === options.headerRow,
  );

  if (chosen === -1) {
    return refuse("header_row_not_usable");
  }

  const rows = offered.map(({ cells }) => cells);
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

export interface EditedCell {
  readonly row: number;
  readonly column: number;
  readonly value: string | null;
  readonly original: string | null;
}

type Edits = () => AsyncIterable<EditedCell>;

async function* correctedRows(
  groups: AsyncIterable<ImportTextResult<ImportTextGroup>>,
  edits: Edits,
): AsyncGenerator<ImportTextResult<ImportTextGroup>, void> {
  const stream = edits()[Symbol.asyncIterator]();

  try {
    let next = await stream.next();

    for await (const group of groups) {
      if (!group.ok || group.value.kind === "end") {
        yield group.ok && !next.done
          ? { ok: false, code: "review_stale" }
          : group;

        return;
      }

      const rows: ImportTextRow[] = [];

      for (const row of group.value.rows) {
        if (next.done || next.value.row > row.ordinal) {
          rows.push(row);
          continue;
        }

        const cells = [...row.cells];

        while (!next.done && next.value.row <= row.ordinal) {
          const edit = next.value;

          if (
            edit.row !== row.ordinal ||
            edit.value === null ||
            edit.original !== (row.cells[edit.column - 1] ?? "") ||
            holdsIdentifier(edit.value) !== undefined
          ) {
            yield { ok: false, code: "review_stale" };

            return;
          }

          while (cells.length < edit.column) {
            cells.push("");
          }

          cells[edit.column - 1] = edit.value;
          next = await stream.next();
        }

        rows.push({ ...row, cells });
      }

      yield { ok: true, value: { kind: "rows", rows } };
    }
  } finally {
    await stream.return?.();
  }
}

export const planFile = async (
  { accepted, source }: CleanFile,
  options: ImportTextOptions,
  review: ImportStagedPlanReview,
  edits?: Edits,
) =>
  await planInParts(() => {
    const groups = readFrom(accepted, source, options);

    return edits === undefined ? groups : correctedRows(groups, edits);
  }, review);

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

export async function readFileStart(
  { accepted, source }: CleanFile,
  {
    separator,
    encoding,
  }: {
    readonly separator?: ImportTextSeparator | undefined;
    readonly encoding?: ImportTextOptions["encoding"] | undefined;
  },
): Promise<FileStart | Refused> {
  const proposal =
    separator === undefined
      ? await proposed(accepted, source, encoding)
      : ({ ok: true, value: separator } as const);

  if (!proposal.ok) {
    return readerRefusal(proposal.code);
  }

  if (proposal.value === null) {
    return { separator: null, rows: [] };
  }

  const read = await firstRows(accepted, source, {
    separator: proposal.value,
    encoding,
  });

  if ("ok" in read) {
    return readerRefusal(read.code);
  }

  const shown = hideLongNumbers(read.map(({ cells }) => cells));

  return {
    separator: proposal.value,
    rows: read.map(({ ordinal }, place) => ({
      row: ordinal,
      cells: shown[place] ?? [],
    })),
  };
}
