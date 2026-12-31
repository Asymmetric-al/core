import {
  CRM_SEARCH_MAX_LENGTH,
  crmTaskCursorSchema,
  crmTaskFiltersSchema,
  crmTaskScopeSchema,
  crmTaskSortSchema,
  partyTextSchema,
  readCrmTaskCursor,
} from "@asym/database/types";
import type {
  CrmTaskCursor,
  CrmTaskScope,
  CrmTaskSort,
} from "@asym/database/types";
import { codePointCount } from "@asym/lib/cms/public-menu";
import { encodeCursor } from "../cursor";
import { parseLimit } from "../../shared/list-query";
import { ApiHttpError } from "../../../shared/api-http-error";

export function encodeCrmTaskCursor(
  scope: CrmTaskScope,
  sort: CrmTaskSort,
  id: string,
  value: CrmTaskCursor["value"],
) {
  return encodeCursor(
    crmTaskCursorSchema.parse({
      id,
      field: sort.field,
      direction: sort.dir,
      value,
      scope,
    }),
  );
}

function parseAfter(
  after: string | null,
  scope: CrmTaskScope,
  sort: CrmTaskSort,
) {
  if (after === null) {
    return null;
  }

  const cursor = readCrmTaskCursor(after, scope, sort);

  if (!cursor) {
    throw new ApiHttpError(400, "Invalid task cursor.");
  }

  return cursor;
}

function parseFilters(value: string | null) {
  if (value === null) {
    return crmTaskFiltersSchema.parse({ and: [] });
  }

  try {
    return crmTaskFiltersSchema.parse(JSON.parse(value));
  } catch {
    throw new ApiHttpError(400, "Invalid task filter.");
  }
}

function validateKeys(params: URLSearchParams, keys: readonly string[]) {
  const seen = new Set<string>();

  for (const key of params.keys()) {
    if (!keys.includes(key) || seen.has(key)) {
      throw new ApiHttpError(400, "Invalid task query.");
    }

    seen.add(key);
  }
}

export function parseCrmTaskQuery(params: URLSearchParams) {
  validateKeys(params, [
    "scope",
    "q",
    "filter",
    "sort",
    "dir",
    "after",
    "limit",
  ]);
  const scope = crmTaskScopeSchema.parse(params.get("scope") ?? "mine");
  const limit = params.get("limit");

  if (limit !== null && !/^0*[1-9]\d*$/u.test(limit)) {
    throw new ApiHttpError(400, "Invalid task limit.");
  }

  const sort = crmTaskSortSchema.parse({
    field: params.get("sort") ?? "urgency",
    dir: params.get("dir") ?? "asc",
  });

  const search = params.get("q")?.trim();

  if (search && codePointCount(search) > CRM_SEARCH_MAX_LENGTH) {
    throw new ApiHttpError(
      400,
      `Task search cannot exceed ${CRM_SEARCH_MAX_LENGTH} characters.`,
    );
  }

  return {
    scope,
    sort,
    search: search ? partyTextSchema.parse(search) : null,
    filters: parseFilters(params.get("filter")),
    cursor: parseAfter(params.get("after"), scope, sort),
    limit: limit === null ? parseLimit(null) : Math.min(Number(limit), 100),
  };
}

export type CrmTaskQuery = ReturnType<typeof parseCrmTaskQuery>;
