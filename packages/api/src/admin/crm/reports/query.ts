import { z } from "zod";

import type { CrmReportFilters, CrmReportSlice } from "@asym/database/types";

const reportSliceSchema = z
  .enum(["funds", "missionaries", "donors"])
  .default("donors");

const LEADING_DATE = /^\d{4}-\d{2}-\d{2}/;

/**
 * A bound as the report applies it: a calendar date ("2026-01-01") stays a
 * date, compared with each gift's date; anything else becomes an instant.
 */
function cleanDate(value: string | null): string | null {
  if (!value) {
    return null;
  }

  const day = z.iso.date().optional().parse(LEADING_DATE.exec(value)?.[0]);

  if (day === value) {
    return day;
  }

  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export interface AdminCrmReportParams {
  slice: CrmReportSlice;
  filters: CrmReportFilters;
}

export function parseAdminCrmReportParams(
  searchParams: URLSearchParams,
): AdminCrmReportParams {
  const slice = reportSliceSchema.parse(searchParams.get("slice") ?? undefined);

  return {
    filters: {
      dateFrom: cleanDate(searchParams.get("dateFrom")),
      dateTo: cleanDate(searchParams.get("dateTo")),
      search: searchParams.get("q")?.trim() || null,
      fundKind:
        slice === "funds" && searchParams.get("fundKind") === "organization"
          ? "organization"
          : null,
    },
    slice,
  };
}
