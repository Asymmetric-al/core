import { isDeepStrictEqual } from "node:util";
import { parseSearchParams } from "@payloadcms/ui/utilities/parseSearchParams";
import { hasDraftsEnabled } from "payload/shared";
import { z } from "zod";

import { actorFind } from "./ports/actor-port";
import {
  applyEveryFilterGroup,
  listFilter,
  separateFilterGroups,
} from "./tenancy/filter-groups";

import type { JsonBodyValue } from "../../lib/value-guards";
import { isString, isObjectValue } from "../../lib/value-guards";

import type {
  CollectionBeforeOperationHook,
  SanitizedConfig,
  ServerFunctionClientArgs,
} from "payload";

const drawerQuery = z.looseObject({ where: listFilter });

export function studioListArguments(
  call: ServerFunctionClientArgs,
): ServerFunctionClientArgs {
  if (call.name !== "render-list") {
    return call;
  }

  const query = drawerQuery.safeParse(call.args.query);

  if (!query.success) {
    return call;
  }

  return {
    ...call,
    args: {
      ...call.args,
      query: { ...query.data, where: separateFilterGroups(query.data.where) },
    },
  };
}

function appendFilter(
  query: URLSearchParams,
  key: string,
  value: JsonBodyValue,
) {
  if (isObjectValue(value)) {
    for (const [field, child] of Object.entries(value)) {
      appendFilter(query, `${key}[${field}]`, child);
    }
  } else if (isString(value)) {
    query.append(key, value);
  }
}

export function groupedListQuery(params: Record<string, string | string[]>) {
  const filters = new URLSearchParams();
  const query = new URLSearchParams();

  for (const [key, value] of Object.entries(params)) {
    const target = key.startsWith("where[") ? filters : query;

    for (const item of Array.isArray(value) ? value : [value]) {
      target.append(key, item);
    }
  }

  if (!filters.size) {
    return null;
  }

  const where = listFilter.safeParse(parseSearchParams(filters).where);

  if (!where.success) {
    return null;
  }

  const grouped = separateFilterGroups(where.data);

  if (isDeepStrictEqual(grouped, where.data)) {
    return null;
  }

  appendFilter(query, "where", z.json().parse(grouped));

  return isDeepStrictEqual(parseSearchParams(query).where, grouped)
    ? query.toString()
    : null;
}

const deleteOperation = z.object({ operation: z.literal("delete") });

const matchLatestDrafts: CollectionBeforeOperationHook = async (hook) => {
  const { args, collection, req } = hook;

  if (
    !("where" in args && args.where) ||
    !deleteOperation.safeParse(hook).success
  ) {
    return args;
  }

  const docs = await actorFind(req, {
    collection: collection.slug,
    draft: true,
    select: { id: true },
    where: args.where,
  });

  args.where = docs.length
    ? { id: { in: docs.map(({ id }) => id) } }
    : { id: { exists: false } };

  return args;
};

export function matchEveryFilterGroup(
  config: SanitizedConfig,
): SanitizedConfig {
  for (const collection of config.collections) {
    collection.hooks = {
      ...collection.hooks,
      beforeOperation: [
        ...(collection.hooks?.beforeOperation ?? []),
        ...(hasDraftsEnabled(collection) ? [matchLatestDrafts] : []),
        applyEveryFilterGroup,
      ],
    };
  }

  return config;
}
