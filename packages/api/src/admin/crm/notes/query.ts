import { z } from "zod";

import {
  decodeBase64Url,
  encodeBase64Url,
  parseLimit,
} from "../../shared/list-query";
import type {
  CrmNoteSortDirection,
  CrmNoteSortField,
} from "@asym/database/types";

export const SUPPORTED_CRM_NOTE_SORT_FIELDS = [
  "updatedAt",
  "createdAt",
  "title",
] as const satisfies readonly CrmNoteSortField[];

export interface CrmNoteCursor {
  offset: number;
}

export interface AdminCrmNotesParams {
  limit: number;
  search: string | null;
  sort: {
    field: CrmNoteSortField;
    direction: CrmNoteSortDirection;
  };
  cursor: CrmNoteCursor | null;
}

function isNoteSortField(value: string): value is CrmNoteSortField {
  const fields: readonly string[] = SUPPORTED_CRM_NOTE_SORT_FIELDS;

  return fields.includes(value);
}

function parseSort(
  fieldValue: string | null,
  directionValue: string | null,
): AdminCrmNotesParams["sort"] {
  if (!fieldValue || !isNoteSortField(fieldValue)) {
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

const MAX_OFFSET = 2_147_483_647;

const crmNoteCursorSchema = z.object({
  offset: z.number().int().min(0).max(MAX_OFFSET),
});

export function encodeCrmNoteCursor(cursor: CrmNoteCursor) {
  return encodeBase64Url(JSON.stringify(cursor));
}

export function decodeCrmNoteCursor(
  value: string | null | undefined,
): CrmNoteCursor | null {
  if (!value) {
    return null;
  }

  try {
    const parsed = crmNoteCursorSchema.safeParse(
      JSON.parse(decodeBase64Url(value)),
    );

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function parseAdminCrmNotesParams(
  searchParams: URLSearchParams,
): AdminCrmNotesParams {
  return {
    limit: parseLimit(searchParams.get("limit")),
    search: searchParams.get("q")?.trim() || null,
    sort: parseSort(searchParams.get("sort"), searchParams.get("dir")),
    cursor: decodeCrmNoteCursor(searchParams.get("after")),
  };
}
