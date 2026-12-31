import {
  CRM_SEARCH_MAX_LENGTH,
  partyDefinitionSchema,
  partyFiltersSchema,
  partySortSchema,
  partyTextSchema,
  readPartyCursor,
} from "@asym/database/types";
import type {
  PartyDefinition,
  PartyFilters,
  PartyScope,
  PartySort,
  PartyView,
  PartyViewsResponse,
} from "@asym/database/types";
import { createMultiParser } from "nuqs";
import type { inferParserType } from "nuqs";
import { z } from "zod";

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
  edited: once,
};

const byName: PartySort = { field: "name", dir: "asc" };

const ALL_COLUMNS = partyDefinitionSchema.shape.columns.element.options;
const KNOWN_COLUMNS = new Set<string>(ALL_COLUMNS);

export type UsablePartyView = PartyView & { definition: PartyDefinition };

export function sameId(
  a: string | null | undefined,
  b: string | null | undefined,
) {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}

export function defaultFilters(): PartyFilters {
  return {
    and: [{ field: "lifecycleStatus", op: "in", value: ["active"] }],
  };
}

export function parseFilter(filter: string | null) {
  if (!filter) {
    return null;
  }

  try {
    return partyFiltersSchema.safeParse(JSON.parse(filter)).data ?? null;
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
      parseFilter(params.filter) ?? defaults?.filters ?? defaultFilters(),
    sort,
    after: readPartyCursor(params.after, scope, sort) ? params.after : null,
  };
}

export type PartyListState = ReturnType<typeof listState>;

export function listDelta({ filters, sort, search, after }: PartyListState) {
  const filter = JSON.stringify(filters);

  return {
    q: search.trim() || null,
    email: null,
    filter: filter === JSON.stringify(defaultFilters()) ? null : filter,
    sort:
      sort.field === byName.field && sort.dir === byName.dir
        ? null
        : `${sort.field}:${sort.dir}`,
    after,
  };
}

export function readColumnOverrides(raw: string | null) {
  if (raw === null) {
    return null;
  }

  const overrides: Record<string, boolean> = {};

  for (const entry of raw.split(",")) {
    if (!entry) {
      continue;
    }

    const hidden = entry.startsWith("-");
    const id = hidden ? entry.slice(1) : entry;

    if (id !== "name" && KNOWN_COLUMNS.has(id)) {
      overrides[id] = !hidden;
    }
  }

  return overrides;
}

export function sameColumnOverrides(
  a: Record<string, boolean>,
  b: Record<string, boolean>,
) {
  return ALL_COLUMNS.every((id) => id === "name" || a[id] === b[id]);
}

export function writeColumnOverrides(
  overrides: Record<string, boolean>,
  baseline: Record<string, boolean>,
): string | null {
  if (sameColumnOverrides(overrides, baseline)) {
    return null;
  }

  return ALL_COLUMNS.filter(
    (id) => id !== "name" && overrides[id] !== undefined,
  )
    .map((id) => (overrides[id] ? id : `-${id}`))
    .join(",");
}

export function columnsFromOverrides(
  widest: Record<string, boolean>,
  overrides: Record<string, boolean>,
  automatic: readonly string[] = [],
): PartyDefinition["columns"] {
  return ALL_COLUMNS.filter(
    (field) =>
      field === "name" ||
      (overrides[field] ??
        (widest[field] !== false || automatic.includes(field))),
  );
}

export function overridesFromColumns(
  widest: Record<string, boolean>,
  columns: readonly string[],
  keepVisible: readonly string[] = [],
  automatic: readonly string[] = [],
) {
  const selected = new Set(columns);
  const overrides: Record<string, boolean> = {};

  for (const field of ALL_COLUMNS) {
    if (field === "name") {
      continue;
    }

    const inView = selected.has(field);

    const visibleByDefault =
      widest[field] !== false || automatic.includes(field);

    if (
      inView !== visibleByDefault ||
      (inView && keepVisible.includes(field))
    ) {
      overrides[field] = inView;
    }
  }

  return overrides;
}

export function sameColumns(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((id) => b.includes(id));
}

export function samePartyDefinition(a: PartyDefinition, b: PartyDefinition) {
  return (
    sameColumns(a.columns, b.columns) &&
    sameColumns(
      a.keepVisible?.filter((id) => a.columns.includes(id)) ?? [],
      b.keepVisible?.filter((id) => b.columns.includes(id)) ?? [],
    ) &&
    JSON.stringify(a.filters) === JSON.stringify(b.filters) &&
    a.sort[0].field === b.sort[0].field &&
    a.sort[0].dir === b.sort[0].dir
  );
}

function readFilterStatus(filterParam: string | null) {
  if (filterParam === null) {
    return "none" as const;
  }

  return parseFilter(filterParam) ? ("valid" as const) : ("invalid" as const);
}

export function resolvePartyView(
  data: PartyViewsResponse | undefined,
  requested: string | null,
  filterParam: string | null,
  sortParam: string | null = null,
  columnsParam: string | null = null,
) {
  const first = data?.views.find(
    (view): view is UsablePartyView =>
      view.isSystem && view.definition !== null,
  );

  if (!data || !first) {
    return {
      chosen: undefined,
      shown: undefined,
      first,
      notice: "",
      fallback: false,
      fromLink: false,
    };
  }

  const requestedId = z.guid().safeParse(requested).data;

  const explicit =
    filterParam !== null || sortParam !== null || columnsParam !== null;

  const targetId = requestedId ?? (explicit ? first.id : data.defaultViewId);
  const found = data.views.find((view) => sameId(view.id, targetId));
  const filter = readFilterStatus(filterParam);

  if (found?.definition) {
    return {
      chosen: found,
      shown: found,
      first,
      notice:
        filter === "invalid"
          ? `The filters in this link can't be read. Showing ${found.name}.`
          : "",
      fallback: false,
      fromLink: false,
    };
  }

  if (found) {
    return {
      chosen: found,
      shown: first,
      first,
      notice:
        filter === "valid"
          ? `${found.error}. Showing the filters from the link.`
          : `${found.error}. Showing ${first.name}.`,
      fallback: filter !== "valid",
      fromLink: filter === "valid",
    };
  }

  if (filter === "valid") {
    return {
      chosen: undefined,
      shown: first,
      first,
      notice:
        "This view is private or was deleted. Showing the filters from the link.",
      fallback: false,
      fromLink: true,
    };
  }

  return {
    chosen: undefined,
    shown: first,
    first,
    notice: `This view is private or was deleted. Showing ${first.name}.`,
    fallback: true,
    fromLink: false,
  };
}

export function partyViewAddress(view: UsablePartyView, state: PartyListState) {
  const { sort, filters } = state;
  const standard = view.definition.sort[0];
  const delta = listDelta(state);
  const filter = JSON.stringify(filters);

  return {
    ...delta,
    view: view.id,
    filter:
      view.isSystem && filter === JSON.stringify(view.definition.filters)
        ? null
        : filter,
    sort:
      view.isSystem &&
      sort.field === standard.field &&
      sort.dir === standard.dir
        ? null
        : `${sort.field}:${sort.dir}`,
  };
}

export function outdatedPrivateCopy(
  view: UsablePartyView,
  params: inferParserType<typeof listParsers>,
) {
  if (
    view.isSystem ||
    !z.guid().safeParse(params.view).success ||
    params.edited === "1"
  ) {
    return null;
  }

  const filter = JSON.stringify(view.definition.filters);
  const sort = `${view.definition.sort[0].field}:${view.definition.sort[0].dir}`;

  if (
    params.filter === filter &&
    params.sort === sort &&
    params.columns === null
  ) {
    return null;
  }

  return { filter, sort, columns: null };
}

export function viewsLoadErrorMessage(
  viewParam: string | null,
  filterParam: string | null,
) {
  if (
    z.guid().safeParse(viewParam).success &&
    parseFilter(filterParam) === null
  ) {
    return "Couldn't load the view in this link. Showing active records.";
  }

  return "Couldn't load views.";
}
