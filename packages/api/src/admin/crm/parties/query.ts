import {
  partyFiltersSchema,
  CRM_SEARCH_MAX_LENGTH,
  partyCursorSchema,
  readPartyCursor,
  partyScopeSchema,
  partySortSchema,
  partyTextSchema,
} from "@asym/database/types";
import type { PartyScope, PartySort } from "@asym/database/types";
import { codePointCount } from "@asym/lib/cms/public-menu";
import type { z } from "zod";
import { encodeCursor } from "../cursor";
import { parseLimit } from "../../shared/list-query";
import { ApiHttpError } from "../../../shared/api-http-error";

export type PartyCursor = z.infer<typeof partyCursorSchema>;

export function encodePartyCursor(
  scope: PartyScope,
  sort: PartySort,
  id: string,
  value: PartyCursor["value"],
) {
  return encodeCursor(
    partyCursorSchema.parse({
      id,
      field: sort.field,
      direction: sort.dir,
      value,
      scope,
    }),
  );
}

function parseAfter(after: string | null, scope: PartyScope, sort: PartySort) {
  if (after === null) {
    return null;
  }

  const cursor = readPartyCursor(after, scope, sort);

  if (!cursor) {
    throw new ApiHttpError(400, "Invalid party cursor.");
  }

  return cursor;
}

function parseFilters(value: string | null) {
  if (value === null) {
    return partyFiltersSchema.parse({ and: [] });
  }

  try {
    return partyFiltersSchema.parse(JSON.parse(value));
  } catch {
    throw new ApiHttpError(400, "Invalid party filter.");
  }
}

function validateKeys(params: URLSearchParams, keys: readonly string[]) {
  const seen = new Set<string>();

  for (const key of params.keys()) {
    if (!keys.includes(key) || seen.has(key)) {
      throw new ApiHttpError(400, "Invalid party query.");
    }

    seen.add(key);
  }
}

export function parsePartyScope(params: URLSearchParams) {
  validateKeys(params, ["scope"]);

  return partyScopeSchema.parse(params.get("scope") ?? "all");
}

export function parsePartyQuery(params: URLSearchParams) {
  validateKeys(params, [
    "scope",
    "q",
    "filter",
    "sort",
    "dir",
    "after",
    "limit",
  ]);
  const scope = partyScopeSchema.parse(params.get("scope") ?? "all");
  const limit = params.get("limit");

  if (limit !== null && !/^0*[1-9]\d*$/u.test(limit)) {
    throw new ApiHttpError(400, "Invalid party limit.");
  }

  const sort = partySortSchema.parse({
    field: params.get("sort") ?? "name",
    dir: params.get("dir") ?? "asc",
  });

  const search = params.get("q")?.trim();

  if (search && codePointCount(search) > CRM_SEARCH_MAX_LENGTH) {
    throw new ApiHttpError(
      400,
      `Party search cannot exceed ${CRM_SEARCH_MAX_LENGTH} characters.`,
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

export type PartyQuery = ReturnType<typeof parsePartyQuery>;
