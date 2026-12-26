import type { ImportTargetProfile } from "./types";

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
    fields: profile.fields.map(({ key, cardinality, kind }) => ({
      key,
      cardinality,
      kind,
    })),
    bounds: maxRowBytes === undefined ? bounds : { ...bounds, maxRowBytes },
  };
}
