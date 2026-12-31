import type {
  CrmTaskCursor,
  CrmTaskFilter,
  CrmTaskFilters,
  CrmTaskPredicate,
  CrmTaskScope,
  CrmTaskSort,
} from "@asym/database/types";

export const crmTaskOrder = {
  urgency: "urgency_rank",
  dueAt: "due_at",
  lastSeenAt: "last_seen_at",
  firstSeenAt: "first_seen_at",
  summary: "summary_sort",
} as const satisfies Record<CrmTaskSort["field"], string>;

const filterColumns = {
  urgency: "urgency",
  status: "status",
} as const;

function quote(value: string) {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function inclusion(column: string, values: string[], negative: boolean) {
  return `${column}.${negative ? "not." : ""}in.(${values.map(quote).join(",")})`;
}

function predicate({ field, op, value }: CrmTaskPredicate): string {
  return inclusion(filterColumns[field], value, op === "notIn");
}

function filterLogic(filter: CrmTaskFilter): string {
  if ("field" in filter) {
    return predicate(filter);
  }

  return "and" in filter
    ? `and(${filter.and.map(filterLogic).join(",")})`
    : `or(${filter.or.map(filterLogic).join(",")})`;
}

function continuation(cursor: CrmTaskCursor) {
  const column = crmTaskOrder[cursor.field];
  const op = cursor.direction === "asc" ? "gt" : "lt";
  const tie = `task_id.${op}.${quote(cursor.id)}`;

  if (cursor.value === null) {
    return `and(${column}.is.null,${tie})`;
  }

  const value =
    cursor.field === "urgency"
      ? String(cursor.value)
      : quote(String(cursor.value));

  const nulls = cursor.field === "dueAt" ? ",due_at.is.null" : "";

  return `or(${column}.${op}.${value},and(${column}.eq.${value},${tie})${nulls})`;
}

export function buildCrmTaskLogic(
  scope: CrmTaskScope,
  filters: CrmTaskFilters,
  cursor: CrmTaskCursor | null,
) {
  const terms: string[] = [];

  if (scope === "mine") {
    terms.push("assigned_to_me.eq.true");
  }

  const empty = "and" in filters && filters.and.length === 0;

  if (!empty) {
    terms.push(filterLogic(filters));
  }

  if (cursor) {
    terms.push(continuation(cursor));
  }

  if (terms.length === 0) {
    return null;
  }

  return terms.length === 1 ? (terms[0] ?? null) : `and(${terms.join(",")})`;
}
