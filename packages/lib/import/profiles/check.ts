import type { ImportTargetField } from "../text";
import type {
  ImportArchiveEntryCheck,
  ImportArchiveEntryFacts,
  ImportArchiveEntryType,
  ImportFileAccepted,
  ImportFileCheck,
  ImportFileFacts,
  ImportFileTooLarge,
  ImportFileType,
  ImportFormatNotReadable,
  ImportProfile,
  SwitchRunningTotals,
  SwitchTotalsCheck,
  SwitchTotalsIncrement,
  SwitchTotalsRefusal,
} from "./types";

const GIGABYTE = 1_000_000_000;
const MEGABYTE = 1_000_000;

const KNOWN_FILE_TYPES: ReadonlySet<string> = new Set<ImportFileType>([
  "csv",
  "tsv",
  "txt",
  "xlsx",
  "zip",
]);

const ARCHIVE_ENTRY_TYPES: ReadonlySet<string> =
  new Set<ImportArchiveEntryType>(["csv", "tsv", "txt", "xlsx"]);

function assertWholeCount(value: number, message: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(message);
  }
}

export function checkImportFile<Type extends ImportArchiveEntryType>(
  profile: ImportProfile,
  file: ImportFileFacts<Type>,
  fields: readonly ImportTargetField[],
): ImportFileAccepted<Type> | ImportFileTooLarge | ImportFormatNotReadable;
export function checkImportFile<Type extends ImportFileType>(
  profile: ImportProfile,
  file: ImportFileFacts<Type>,
  fields: readonly ImportTargetField[],
): ImportFileCheck<Type>;
export function checkImportFile<Type extends ImportFileType>(
  profile: ImportProfile,
  { type, sizeBytes }: ImportFileFacts<Type>,
  fields: readonly ImportTargetField[],
): ImportFileCheck<Type> {
  assertWholeCount(
    sizeBytes,
    "A file size must be a whole number of zero or more",
  );

  if (!KNOWN_FILE_TYPES.has(type)) {
    throw new TypeError("This import file type is not known");
  }

  const { id, version, purpose, bounds, workbook, archive, maxFileBytes } =
    profile;

  const limitBytes = Object.hasOwn(maxFileBytes, type)
    ? maxFileBytes[type]
    : undefined;

  if (limitBytes === undefined) {
    return {
      ok: false,
      code: "file_type_not_allowed",
      profileId: id,
      profileVersion: version,
      type,
      sizeBytes,
    };
  }

  const facts = {
    profileId: id,
    profileVersion: version,
    type,
    sizeBytes,
    limitBytes,
  };

  if (sizeBytes > facts.limitBytes) {
    return { ok: false, code: "file_too_large", ...facts };
  }

  const target = { id, version, purpose, fields, bounds };

  if (type === "xlsx") {
    return workbook === undefined
      ? { ok: false, code: "format_not_readable", ...facts }
      : {
          ok: true,
          ...facts,
          target: {
            ...target,
            workbook: { ...workbook, maxFileBytes: facts.limitBytes },
          },
        };
  }

  if (type === "zip") {
    return archive === undefined
      ? { ok: false, code: "format_not_readable", ...facts }
      : {
          ok: true,
          ...facts,
          target: {
            ...target,
            ...(workbook !== undefined && {
              workbook: { ...workbook, maxFileBytes: maxFileBytes.xlsx },
            }),
            archive: {
              ...archive,
              maxFileBytes: facts.limitBytes,
              entryMaxBytes: {
                csv: maxFileBytes.csv,
                tsv: maxFileBytes.tsv,
                txt: maxFileBytes.txt,
                xlsx: maxFileBytes.xlsx,
              },
            },
          },
        };
  }

  return { ok: true, ...facts, target };
}

export function checkImportArchiveEntry<Type extends ImportArchiveEntryType>(
  profile: ImportProfile,
  { type, compressedBytes, uncompressedBytes }: ImportArchiveEntryFacts<Type>,
  fields: readonly ImportTargetField[],
): ImportArchiveEntryCheck<Type> {
  assertWholeCount(
    compressedBytes,
    "An archive entry compressed size must be a whole number of zero or more",
  );
  assertWholeCount(
    uncompressedBytes,
    "An archive entry uncompressed size must be a whole number of zero or more",
  );

  const { id, version, archive, maxFileBytes } = profile;

  if (!ARCHIVE_ENTRY_TYPES.has(type)) {
    return {
      ok: false,
      code: "entry_type_not_allowed",
      profileId: id,
      profileVersion: version,
      compressedBytes,
      uncompressedBytes,
    };
  }

  if (archive === undefined) {
    return {
      ok: false,
      code: "format_not_readable",
      profileId: id,
      profileVersion: version,
      type,
      compressedBytes,
      uncompressedBytes,
    };
  }

  const limitBytes = maxFileBytes[type];

  if (uncompressedBytes > limitBytes) {
    return {
      ok: false,
      code: "entry_too_large",
      profileId: id,
      profileVersion: version,
      type,
      compressedBytes,
      uncompressedBytes,
      limitBytes,
    };
  }

  if (
    BigInt(uncompressedBytes) >
    BigInt(archive.maxExpansionRatio) * BigInt(compressedBytes)
  ) {
    return {
      ok: false,
      code: "entry_ratio_exceeded",
      profileId: id,
      profileVersion: version,
      type,
      compressedBytes,
      uncompressedBytes,
      limitBytes,
      maxExpansionRatio: archive.maxExpansionRatio,
    };
  }

  const checked = checkImportFile(
    profile,
    { type, sizeBytes: uncompressedBytes },
    fields,
  );

  if (!checked.ok) {
    return {
      ok: false,
      code: "format_not_readable",
      profileId: id,
      profileVersion: version,
      type,
      compressedBytes,
      uncompressedBytes,
    };
  }

  return {
    ok: true,
    profileId: id,
    profileVersion: version,
    type,
    compressedBytes,
    uncompressedBytes,
    limitBytes,
    maxExpansionRatio: archive.maxExpansionRatio,
    target: checked.target,
  };
}

export function checkSwitchTotals(
  profile: ImportProfile,
  running: SwitchRunningTotals,
  next: SwitchTotalsIncrement = {},
): SwitchTotalsCheck {
  if (
    profile.secondHeavyJob !== "waiting_to_start" ||
    profile.switchTotals === undefined
  ) {
    throw new TypeError("This import profile has no Switch totals");
  }

  const addedBytes = next.addedBytes ?? 0;
  const addedRows = next.addedRows ?? 0;

  assertWholeCount(
    running.totalBytes,
    "Switch running bytes must be a whole number of zero or more",
  );
  assertWholeCount(
    running.totalRows,
    "Switch running rows must be a whole number of zero or more",
  );
  assertWholeCount(
    addedBytes,
    "Switch added bytes must be a whole number of zero or more",
  );
  assertWholeCount(
    addedRows,
    "Switch added rows must be a whole number of zero or more",
  );

  const nextBytes = running.totalBytes + addedBytes;
  const nextRows = running.totalRows + addedRows;

  assertWholeCount(
    nextBytes,
    "Switch total bytes must stay within safe whole numbers",
  );
  assertWholeCount(
    nextRows,
    "Switch total rows must stay within safe whole numbers",
  );

  const { id, version, switchTotals } = profile;

  if (nextBytes > switchTotals.maxTotalBytes) {
    return {
      ok: false,
      code: "switch_bytes_limit_exceeded",
      profileId: id,
      profileVersion: version,
      totalBytes: nextBytes,
      limitBytes: switchTotals.maxTotalBytes,
      guidance: "split_by_family_or_year",
    };
  }

  if (nextRows > switchTotals.maxTotalRows) {
    return {
      ok: false,
      code: "switch_rows_limit_exceeded",
      profileId: id,
      profileVersion: version,
      totalRows: nextRows,
      limitRows: switchTotals.maxTotalRows,
      guidance: "split_by_family_or_year",
    };
  }

  return {
    ok: true,
    profileId: id,
    profileVersion: version,
    totals: { totalBytes: nextBytes, totalRows: nextRows },
    limits: {
      maxTotalBytes: switchTotals.maxTotalBytes,
      maxTotalRows: switchTotals.maxTotalRows,
    },
  };
}

function inWords(bytes: number, round: (value: number) => number): string {
  const [unit, name] = bytes >= GIGABYTE ? [GIGABYTE, "GB"] : [MEGABYTE, "MB"];

  return `${round(bytes / (unit / 10)) / 10} ${name}`;
}

export function importFileTooLargeText({
  sizeBytes,
  limitBytes,
}: ImportFileTooLarge): string {
  const size = inWords(sizeBytes, Math.ceil);
  const limit = inWords(limitBytes, Math.floor);

  return `This file is ${size}. The limit is ${limit}. Export by year or split the file.`;
}

export function switchTotalsExceededText(refusal: SwitchTotalsRefusal): string {
  if (refusal.code === "switch_bytes_limit_exceeded") {
    const total = inWords(refusal.totalBytes, Math.ceil);
    const limit = inWords(refusal.limitBytes, Math.floor);

    return `This Switch would reach ${total}. The limit is ${limit}. Split the Switch by record family or year.`;
  }

  const total = refusal.totalRows.toLocaleString("en-US");
  const limit = refusal.limitRows.toLocaleString("en-US");

  return `This Switch would reach ${total} rows. The limit is ${limit} rows. Split the Switch by record family or year.`;
}
