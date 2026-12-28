import {
  partyFiltersSchema,
  partySortSchema,
  partyTextSchema,
} from "@asym/database/types";
import type { PartyFilters, PartyScope, PartySort } from "@asym/database/types";
import { parseAsString } from "nuqs";
import type { inferParserType } from "nuqs";
import { z } from "zod";

export const listParsers = {
  q: parseAsString,
  email: parseAsString,
  filter: parseAsString,
  sort: parseAsString,
  after: parseAsString,
  view: parseAsString,
};

const byName: PartySort = { field: "name", dir: "asc" };

function defaultFilters(scope: PartyScope): PartyFilters {
  return {
    and:
      scope === "all"
        ? []
        : [{ field: "lifecycleStatus", op: "in", value: ["active"] }],
  };
}

function parseFilter(filter: string | null) {
  if (!filter) {
    return null;
  }

  try {
    return partyFiltersSchema.safeParse(JSON.parse(filter)).data;
  } catch {
    return null;
  }
}

export function listState(
  scope: PartyScope,
  params: inferParserType<typeof listParsers>,
) {
  const [field, dir, ...extra] = params.sort?.split(":") ?? [];
  const query = params.q?.trim() || params.email?.trim();

  return {
    scope,
    search: partyTextSchema.safeParse(query).data ?? "",
    filters: parseFilter(params.filter) ?? defaultFilters(scope),
    sort:
      (extra.length === 0 && partySortSchema.safeParse({ field, dir }).data) ||
      byName,
    after: z.base64url().min(1).safeParse(params.after).data ?? null,
  };
}

export type PartyListState = ReturnType<typeof listState>;

export function listDelta({
  scope,
  filters,
  sort,
  search,
  after,
}: PartyListState) {
  const filter = JSON.stringify(filters);

  return {
    q: search.trim() || null,
    email: null,
    filter: filter === JSON.stringify(defaultFilters(scope)) ? null : filter,
    sort:
      sort.field === byName.field && sort.dir === byName.dir
        ? null
        : `${sort.field}:${sort.dir}`,
    after,
  };
}
