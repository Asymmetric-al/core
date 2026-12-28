import {
  CRM_SEARCH_MAX_LENGTH,
  readPartyCursor,
  partyFiltersSchema,
  partySortSchema,
  partyTextSchema,
} from "@asym/database/types";
import type {
  PartyDefinition,
  PartyFilters,
  PartyScope,
  PartySort,
} from "@asym/database/types";
import { createMultiParser } from "nuqs";
import type { inferParserType } from "nuqs";

const once = createMultiParser<string>({
  parse: (values) => (values.length === 1 ? (values[0] ?? null) : null),
  serialize: (value) => [value],
});

export const listParsers = {
  q: once,
  email: once,
  filter: once,
  sort: once,
  after: once,
  view: once,
  columns: once,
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

export function limitSearch(value: string) {
  let search = "";
  let count = 0;

  for (const point of value.trimStart()) {
    if (count === CRM_SEARCH_MAX_LENGTH) {
      break;
    }

    search += point;
    count += 1;
  }

  return search;
}

export function listState(
  scope: PartyScope,
  params: inferParserType<typeof listParsers>,
  defaults?: PartyDefinition,
) {
  const [field, dir, ...extra] = params.sort?.split(":") ?? [];
  const query = params.q?.trim() || params.email?.trim() || "";
  const search = limitSearch(query).trimEnd();

  const requested =
    extra.length === 0
      ? partySortSchema.safeParse({ field, dir }).data
      : undefined;

  const sort = requested ?? defaults?.sort[0] ?? byName;

  return {
    scope,
    search: partyTextSchema.safeParse(search).data ?? "",
    filters:
      parseFilter(params.filter) ?? defaults?.filters ?? defaultFilters(scope),
    sort,
    after: readPartyCursor(params.after, scope, sort) ? params.after : null,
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
