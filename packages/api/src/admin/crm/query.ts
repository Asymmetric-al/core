import { z } from "zod";

import {
  decodeBase64Url,
  encodeBase64Url,
  getNormalizedValues,
  parseLimit,
} from "../shared/list-query";

export const SUPPORTED_CRM_SORT_FIELDS = [
  "updatedAt",
  "createdAt",
  "name",
  "recordType",
  "lifecycleStatus",
  "lifetimeGiving",
  "lastGiftAt",
] as const;

export type CrmSortField = (typeof SUPPORTED_CRM_SORT_FIELDS)[number];

export type CrmSortDirection = "asc" | "desc";

export interface CrmCursor {
  id: string;
  field: CrmSortField;
  direction: CrmSortDirection;
  value: string | number | null;
}

export interface AdminCrmFilters {
  recordTypes: string[];
  lifecycleStatuses: string[];
  tags: string[];
  hasPortal: boolean | null;
}

export interface AdminCrmParams {
  limit: number;
  search: string | null;
  sort: {
    field: CrmSortField;
    direction: CrmSortDirection;
  };
  cursor: CrmCursor | null;
  filters: AdminCrmFilters;
}

function isSortField(value: string): value is CrmSortField {
  const fields: readonly string[] = SUPPORTED_CRM_SORT_FIELDS;

  return fields.includes(value);
}

function parseSort(
  fieldValue: string | null,
  directionValue: string | null,
): AdminCrmParams["sort"] {
  if (!fieldValue || !isSortField(fieldValue)) {
    return {
      field: "updatedAt",
      direction: "desc",
    };
  }

  return {
    field: fieldValue,
    direction: directionValue === "asc" ? "asc" : "desc",
  };
}

const crmCursorSchema = z.object({
  id: z.string().min(1),
  field: z.enum(SUPPORTED_CRM_SORT_FIELDS),
  direction: z.enum(["asc", "desc"]),
  value: z.union([z.string(), z.number(), z.null()]),
});

export function encodeCrmCursor(cursor: CrmCursor) {
  return encodeBase64Url(JSON.stringify(cursor));
}

export function decodeCrmCursor(
  value: string | null | undefined,
): CrmCursor | null {
  if (!value) {
    return null;
  }

  try {
    const parsed = crmCursorSchema.safeParse(
      JSON.parse(decodeBase64Url(value)),
    );

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function parseHasPortal(value: string | null): boolean | null {
  if (value === "true") {
    return true;
  }

  if (value === "false") {
    return false;
  }

  return null;
}

export function parseAdminCrmParams(
  searchParams: URLSearchParams,
): AdminCrmParams {
  const sort = parseSort(searchParams.get("sort"), searchParams.get("dir"));
  const search = searchParams.get("q")?.trim() || null;

  return {
    limit: parseLimit(searchParams.get("limit")),
    search,
    sort,
    cursor: decodeCrmCursor(searchParams.get("after")),
    filters: {
      recordTypes: getNormalizedValues(searchParams, "recordType"),
      lifecycleStatuses: getNormalizedValues(searchParams, "status"),
      tags: getNormalizedValues(searchParams, "tag"),
      hasPortal: parseHasPortal(searchParams.get("hasPortal")),
    },
  };
}
