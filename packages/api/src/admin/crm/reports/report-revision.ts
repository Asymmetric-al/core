import { createHash } from "node:crypto";

import { toJson } from "@asym/database/types";

import type {
  AdminCrmReportCompleteness,
  CrmReportRow,
  CrmReportSlice,
  Json,
  JsonObject,
} from "@asym/database/types";

/** What a report group's source revision covers (F11(c), fix check G3). */
export type ReportGroupFacts = Readonly<{
  tenantId: string;
  slice: CrmReportSlice;
  groupId: string;
  row: CrmReportRow;
  completeness: AdminCrmReportCompleteness;
  anonymous: boolean;
}>;

function isJsonObject(value: Json): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * A value with every object's keys sorted, recursively, so the same values in
 * another key order serialize alike (re-check H5).
 */
function canonical(value: Json): Json {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }

  if (isJsonObject(value)) {
    const sorted: JsonObject = {};

    for (const key of Object.keys(value).sort()) {
      const entry = value[key];

      if (entry !== undefined) {
        sorted[key] = canonical(entry);
      }
    }

    return sorted;
  }

  return value;
}

/**
 * A digest of one fixed-order tuple: the group's tenant, slice and qualified
 * group ID, every value of its row, the report's completeness and the
 * anonymity the export decided. It binds a row to its tenant and its group:
 * the export recomputes it from the group it serializes, and any difference
 * fails the whole export.
 */
export function reportGroupRevision({
  tenantId,
  slice,
  groupId,
  row,
  completeness,
  anonymous,
}: ReportGroupFacts): string {
  const tuple = [
    tenantId,
    slice,
    groupId,
    row.id,
    row.label,
    row.amountCents,
    JSON.stringify(canonical(toJson(row.amounts ?? null))),
    row.giftCount,
    row.donorCount,
    row.lastGiftAt,
    row.status,
    JSON.stringify(canonical(toJson(row.metadata ?? null))),
    completeness.complete,
    completeness.includedGiftCount,
    completeness.donationLimit,
    anonymous,
  ];

  return createHash("sha256").update(JSON.stringify(tuple)).digest("hex");
}
