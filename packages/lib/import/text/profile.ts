import type {
  ImportArchiveBounds,
  ImportTargetProfile,
  ImportWorkbookBounds,
} from "./types";

function resolveWorkbook({
  maxFileBytes,
  maxMembers,
  maxExpandedBytes,
  maxExpansionRatio,
  maxHeldBytes,
  maxRowBytes,
  maxXmlDepth,
  maxXmlAttributes,
  maxXmlPrefixes,
  maxNameLength,
  maxFormatLength,
  maxMergedAreas,
  maxFormulaAreas,
  maxFilledSlots,
  maxTextBytes,
}: ImportWorkbookBounds): ImportWorkbookBounds {
  const limits = {
    maxFileBytes,
    maxMembers,
    maxExpandedBytes,
    maxExpansionRatio,
    maxHeldBytes,
    maxRowBytes,
    maxXmlDepth,
    maxXmlAttributes,
    maxXmlPrefixes,
    maxNameLength,
    maxFormatLength,
    maxMergedAreas,
    maxFormulaAreas,
    maxFilledSlots,
    maxTextBytes,
  };

  for (const limit of Object.values(limits)) {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new TypeError("Every import limit must be a positive whole number");
    }
  }

  return limits;
}

function resolveArchive({
  maxFileBytes,
  maxMembers,
  maxNameLength,
  maxExpandedBytes,
  maxExpansionRatio,
  entryMaxBytes,
}: ImportArchiveBounds): ImportArchiveBounds {
  const entries = {
    csv: entryMaxBytes.csv,
    tsv: entryMaxBytes.tsv,
    txt: entryMaxBytes.txt,
    xlsx: entryMaxBytes.xlsx,
  };

  for (const limit of [
    maxFileBytes,
    maxMembers,
    maxNameLength,
    maxExpandedBytes,
    maxExpansionRatio,
    ...Object.values(entries),
  ]) {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new TypeError("Every import limit must be a positive whole number");
    }
  }

  return {
    maxFileBytes,
    maxMembers,
    maxNameLength,
    maxExpandedBytes,
    maxExpansionRatio,
    entryMaxBytes: entries,
  };
}

export function resolveProfile(
  profile: ImportTargetProfile,
): ImportTargetProfile {
  const { maxRows, maxSlots, maxCellBytes, maxColumns, maxRowBytes } =
    profile.bounds;

  for (const limit of [
    maxRows,
    maxSlots,
    maxCellBytes,
    maxColumns,
    maxRowBytes ?? 1,
  ]) {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new TypeError("Every import limit must be a positive whole number");
    }
  }

  const bounds = { maxRows, maxSlots, maxCellBytes, maxColumns };

  return {
    id: profile.id,
    version: profile.version,
    purpose: profile.purpose,
    ...(profile.workbook && { workbook: resolveWorkbook(profile.workbook) }),
    ...(profile.archive && { archive: resolveArchive(profile.archive) }),
    fields: profile.fields.map(({ key, cardinality, kind }) => ({
      key,
      cardinality,
      kind,
    })),
    bounds: maxRowBytes === undefined ? bounds : { ...bounds, maxRowBytes },
  };
}
