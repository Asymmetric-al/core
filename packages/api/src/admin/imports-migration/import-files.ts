import {
  createColumnsReader,
  createRowWidths,
  holdsIdentifier,
  inDoubtFor,
  isWithheld,
  refusedHeader,
  withheldCells,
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
import { FILE_WORDS } from "./import-words";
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

export async function openCleanFile(
  { custody }: Pick<ImportOwners, "custody">,
  { tenantId, file }: Pick<ImportRecord, "tenantId" | "file">,
  fields: readonly PeopleField[],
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
        source: () => ({
          sourceRef: file.id,
          sourceDigest: verdict.digest,
          parts: custody.read(held),
        }),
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
  columns: ImportTextSummary["columns"],
  foundIn: (column: number) => ColumnFindings,
  { areAligned }: Pick<ReturnType<typeof createRowWidths>, "areAligned">,
): ReadColumns["columns"] {
  const read = columns.map((column) => {
    const { ordinal, header, above } = column;
    const found = inDoubtFor(foundIn(ordinal), above);

    return {
      ...column,
      keptHeader: found.doubt?.above === undefined ? header : "",
      isRefused: refusedHeader(header) !== undefined,
      isProtected: isWithheld(header, found, undefined),
      found,
    };
  });

  const refused = read.flatMap(({ ordinal, isRefused }) =>
    isRefused ? [ordinal] : [],
  );

  const isShifted =
    read.some(({ isProtected }) => isProtected) &&
    !areAligned(columns.length, refused);

  return read.map(({ isRefused: _, isProtected, found, ...column }) => ({
    ...column,
    found: isShifted || isProtected ? withoutExamples(found) : found,
  }));
}

export async function readColumns(
  { accepted, source }: CleanFile,
  options: ImportTextOptions,
): Promise<ReadColumns | Refused> {
  const findings = createColumnsReader(() => ({}));
  const widths = createRowWidths();

  for await (const group of readFrom(accepted, source, options)) {
    if (!group.ok) {
      return group.code === "columns_unresolved"
        ? refuse("header_row_not_usable")
        : readerRefusal(group.code);
    }

    if (group.value.kind === "rows") {
      findings.add(group.value.rows);
      widths.add(group.value.rows);
    } else {
      const { rowCount, columns } = group.value.text;

      return columns.some(({ header }) => holdsIdentifier(header) !== undefined)
        ? refuse("header_row_not_usable")
        : {
            rowCount,
            columns: protectedColumns(columns, findings.found, widths),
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

const FIRST_ROWS = 10;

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
) => await readFirstRows(source(), options, accepted.target);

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

  if (!read.ok) {
    return readerRefusal(read.code);
  }

  const rows = read.value.slice(0, FIRST_ROWS);
  const withheld = withheldCells(rows.map(({ cells }) => cells));

  return {
    separator: proposal.value,
    rows: rows.map(({ ordinal, cells }, place) => ({
      row: ordinal,
      cells: cells.map((cell, index) =>
        withheld[place]?.[index] === true ? FILE_WORDS.notShown : cell,
      ),
    })),
  };
}
