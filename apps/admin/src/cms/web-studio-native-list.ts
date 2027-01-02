import { getPreferences } from "@payloadcms/ui/utilities/getPreferences";
import { isNumber } from "payload/shared";

import { isJsonBodyRecord, isString } from "../../lib/value-guards";
import { PRINCIPAL_LINKS_SLUG } from "./access/tenant-context";
import {
  boundedRowCount,
  isRowCount,
  listPreferenceKey,
} from "./list-preferences";

import type { JsonBodyValue } from "../../lib/value-guards";
import type { DefaultDocumentIDType, ListQuery, Payload } from "payload";

type Search<Value> = { [key: string]: Value };

function areBoundedGroups(
  asked: JsonBodyValue | ListQuery["queryByGroup"],
): boolean {
  try {
    const groups: unknown = isString(asked) ? JSON.parse(asked) : asked;

    return (
      isJsonBodyRecord(groups) &&
      Object.values(groups).every(
        (group) =>
          isJsonBodyRecord(group) &&
          (group.limit === undefined || isRowCount(group.limit)),
      )
    );
  } catch {
    return false;
  }
}

function isPassedOn(key: string, value: JsonBodyValue): boolean {
  if (key === "queryByGroup") {
    return areBoundedGroups(value);
  }

  const name = key.split(/[[\]]/).find(Boolean);

  return name !== "limit" && name !== "queryByGroup" && !isNumber(key);
}

function listOnPath([area, slug, view, id]: string[]): string | undefined {
  return area === "collections" && (!view || (view === "trash" && !id))
    ? slug
    : undefined;
}

async function savedRowCount(
  slug: string,
  payload: Payload,
  userId: DefaultDocumentIDType,
): Promise<JsonBodyValue> {
  const preference: unknown = await getPreferences(
    listPreferenceKey(slug),
    payload,
    userId,
    PRINCIPAL_LINKS_SLUG,
  );

  return isJsonBodyRecord(preference) && isJsonBodyRecord(preference.value)
    ? preference.value.limit
    : undefined;
}

export function boundedSearch<Value extends JsonBodyValue>(
  search: Search<Value>,
  saved?: JsonBodyValue,
): Search<Value | string> {
  const asked = isNumber(search.limit) ? search.limit : saved;

  const rows: [string, string][] =
    asked === undefined ? [] : [["limit", String(boundedRowCount(asked))]];

  const others = Object.entries(search).filter(([key, value]) =>
    isPassedOn(key, value),
  );

  return Object.fromEntries<Value | string>([...rows, ...others]);
}

export async function boundedSearchParams({
  path,
  payload,
  search,
  userId,
}: {
  path: string[];
  payload: () => Promise<Payload>;
  search: Search<string | string[]>;
  userId: string;
}): Promise<Search<string | string[]>> {
  const slug = isNumber(search.limit) ? undefined : listOnPath(path);

  const saved = slug
    ? await savedRowCount(slug, await payload(), userId)
    : undefined;

  return boundedSearch(search, saved);
}

export async function boundedListQuery({
  payload,
  query,
  slug,
  userId,
}: {
  payload: Payload;
  query: ListQuery;
  slug: string;
  userId: DefaultDocumentIDType;
}): Promise<ListQuery> {
  let rows: JsonBodyValue = isNumber(query.limit)
    ? query.limit
    : await savedRowCount(slug, payload, userId);

  if (rows === undefined) {
    const list = payload.config.collections.find(
      (collection) => collection.slug === slug,
    );

    rows = list?.admin.pagination?.defaultLimit;
  }

  return {
    ...query,
    limit: boundedRowCount(rows),
    queryByGroup: areBoundedGroups(query.queryByGroup)
      ? query.queryByGroup
      : undefined,
  };
}
