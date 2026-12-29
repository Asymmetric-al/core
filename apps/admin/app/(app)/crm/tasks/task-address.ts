import {
  crmTaskDefinitionSchema,
  crmTaskFiltersSchema,
  crmTaskScopeSchema,
  crmTaskSortSchema,
  partyTextSchema,
  readCrmTaskCursor,
} from "@asym/database/types";
import type {
  CrmTaskColumnId,
  CrmTaskFilters,
  CrmTaskScope,
  CrmTaskSort,
} from "@asym/database/types";
import { createMultiParser } from "nuqs";
import type { inferParserType } from "nuqs";
import { limitSearch } from "../list-address";

const once = createMultiParser<string>({
  parse: (values) => (values.length === 1 ? (values[0] ?? null) : null),
  serialize: (value) => [value],
});

export const taskParsers = {
  view: once,
  q: once,
  filter: once,
  sort: once,
  after: once,
  columns: once,
};

export interface CrmTaskSystemView {
  id: CrmTaskScope;
  name: string;
  description: string;
}

const MY_TASKS_VIEW: CrmTaskSystemView = {
  id: "mine",
  name: "My tasks",
  description: "Open tasks assigned to you",
};

const ALL_TASKS_VIEW: CrmTaskSystemView = {
  id: "all",
  name: "All tasks",
  description: "All open tasks you can see",
};

export const CRM_TASK_VIEWS: readonly [CrmTaskSystemView, CrmTaskSystemView] = [
  MY_TASKS_VIEW,
  ALL_TASKS_VIEW,
];

const defaultSort: CrmTaskSort = { field: "urgency", dir: "asc" };

const ALL_COLUMNS = crmTaskDefinitionSchema.shape.columns.element.options;
const KNOWN_COLUMNS = new Set<string>(ALL_COLUMNS);

export function defaultTaskFilters(): CrmTaskFilters {
  return { and: [] };
}

export function parseTaskFilter(filter: string | null) {
  if (!filter) {
    return null;
  }

  try {
    return crmTaskFiltersSchema.safeParse(JSON.parse(filter)).data ?? null;
  } catch {
    return null;
  }
}

export function readTaskColumnOverrides(raw: string | null) {
  if (raw === null) {
    return {};
  }

  const overrides: Record<string, boolean> = {};

  for (const entry of raw.split(",")) {
    if (!entry) {
      continue;
    }

    const hidden = entry.startsWith("-");
    const id = hidden ? entry.slice(1) : entry;

    if (id !== "summary" && KNOWN_COLUMNS.has(id)) {
      overrides[id] = !hidden;
    }
  }

  return overrides;
}

export function writeTaskColumnOverrides(
  overrides: Record<string, boolean>,
): string | null {
  const entries = ALL_COLUMNS.filter(
    (id) => id !== "summary" && overrides[id] !== undefined,
  ).map((id) => (overrides[id] ? id : `-${id}`));

  return entries.length ? entries.join(",") : null;
}

export function taskViewMeta(scope: CrmTaskScope): CrmTaskSystemView {
  return CRM_TASK_VIEWS.find((view) => view.id === scope) ?? CRM_TASK_VIEWS[0];
}

export function taskState(params: inferParserType<typeof taskParsers>) {
  const scope = crmTaskScopeSchema.safeParse(params.view).data ?? "mine";
  const [field, dir, ...extra] = params.sort?.split(":") ?? [];
  const search = limitSearch(params.q?.trim() ?? "").trimEnd();

  const sort =
    extra.length === 0
      ? (crmTaskSortSchema.safeParse({ field, dir }).data ?? defaultSort)
      : defaultSort;

  const parsedFilter = parseTaskFilter(params.filter);

  const notice =
    params.filter !== null && parsedFilter === null
      ? `The filters in this link can't be read. Showing ${taskViewMeta(scope).name}.`
      : "";

  return {
    scope,
    search: partyTextSchema.safeParse(search).data ?? "",
    filters: parsedFilter ?? defaultTaskFilters(),
    sort,
    after: readCrmTaskCursor(params.after, scope, sort) ? params.after : null,
    columnOverrides: readTaskColumnOverrides(params.columns),
    notice,
  };
}

export type TaskListState = ReturnType<typeof taskState>;

export function taskDelta({
  scope,
  search,
  filters,
  sort,
  after,
}: Pick<TaskListState, "scope" | "search" | "filters" | "sort" | "after">) {
  const filter = JSON.stringify(filters);

  return {
    view: scope === "mine" ? null : scope,
    q: search.trim() || null,
    filter: filter === JSON.stringify(defaultTaskFilters()) ? null : filter,
    sort:
      sort.field === defaultSort.field && sort.dir === defaultSort.dir
        ? null
        : `${sort.field}:${sort.dir}`,
    after,
  };
}

export function isTaskColumnId(value: string): value is CrmTaskColumnId {
  return KNOWN_COLUMNS.has(value);
}
