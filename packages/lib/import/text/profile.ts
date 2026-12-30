import type { ImportTargetProfile, ImportWorkbookBounds } from "./types";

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
    fields: profile.fields.map(({ key, cardinality, kind }) => ({
      key,
      cardinality,
      kind,
    })),
    bounds: maxRowBytes === undefined ? bounds : { ...bounds, maxRowBytes },
  };
}
