import type {
  PartyScope,
  PartySort,
  PartyFilter,
  PartyFilters,
  PartyPredicate,
} from "@asym/database/types";
import type { PartyCursor } from "./query";

export const partyOrder = {
  name: "display_name",
  hasLogin: "has_login",
  isWorker: "is_worker",
  kind: "party_kind",
  lifecycleStatus: "lifecycle_status",
  createdAt: "created_at",
  lastTouchAt: "last_touch_at",
} as const satisfies Record<PartySort["field"], string>;

const columns = {
  ...partyOrder,
  orgType: "org_type",
  portal: partyOrder.hasLogin,
  worker: partyOrder.isWorker,
  tags: "tags",
};

const scopes = {
  all: { kind: null, orgType: null },
  people: { kind: "person", orgType: null },
  organizations: { kind: "org", orgType: null },
  churches: { kind: "org", orgType: "church" },
  households: { kind: "household", orgType: null },
} as const;

export function partyScope(scope: PartyScope) {
  return scopes[scope];
}

function quote(value: string) {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function inclusion(
  column: string,
  values: (string | null)[],
  negative: boolean,
) {
  const known = values.filter((value) => value !== null);
  const missing = `${column}.${negative ? "not." : ""}is.null`;

  if (!known.length) {
    return missing;
  }

  const list = `${column}.${negative ? "not." : ""}in.(${known.map(quote).join(",")})`;

  if (values.includes(null)) {
    return `${negative ? "and" : "or"}(${missing},${list})`;
  }

  return negative && column !== "lifecycle_status"
    ? `or(${column}.is.null,${list})`
    : list;
}

function predicate({ field, op, value }: PartyPredicate): string {
  const column = columns[field];

  if (field === "tags") {
    const array = quote(`{${value.map(quote).join(",")}}`);

    return op === "none"
      ? `or(tags.is.null,tags.not.ov.${array})`
      : `tags.ov.${array}`;
  }

  if (field === "kind" || field === "orgType" || field === "lifecycleStatus") {
    return inclusion(column, value, op === "notIn");
  }

  if (op === "is") {
    return `${column}.eq.${quote(String(value))}`;
  }

  return `${column}.${op === "after" ? "gt" : "lt"}.${quote(value)}`;
}

function filterLogic(filter: PartyFilter): string {
  if ("field" in filter) {
    return predicate(filter);
  }

  return "and" in filter
    ? `and(${filter.and.map(filterLogic).join(",")})`
    : `or(${filter.or.map(filterLogic).join(",")})`;
}

function continuation(cursor: PartyCursor) {
  const column = partyOrder[cursor.field];
  const op = cursor.direction === "asc" ? "gt" : "lt";
  const tie = `party_id.${op}.${quote(cursor.id)}`;

  if (cursor.value === null) {
    return `and(${column}.is.null,${tie})`;
  }

  const value = quote(String(cursor.value));
  const nulls = cursor.field === "kind" ? ",party_kind.is.null" : "";

  return `or(${column}.${op}.${value},and(${column}.eq.${value},${tie})${nulls})`;
}

export function buildPartyLogic(
  scope: PartyScope,
  filters: PartyFilters,
  cursor: PartyCursor | null,
) {
  const { kind, orgType } = partyScope(scope);
  const terms: string[] = [];

  if (kind) {
    terms.push(`party_kind.eq.${quote(kind)}`);
  }

  if (orgType) {
    terms.push(`org_type.eq.${quote(orgType)}`);
  }

  if (!("and" in filters) || filters.and.length > 0) {
    terms.push(filterLogic(filters));
  }

  if (cursor) {
    terms.push(continuation(cursor));
  }

  return terms.length > 1 ? `and(${terms.join(",")})` : (terms[0] ?? null);
}
