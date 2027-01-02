import { budgetLimit, withinBudget } from "@asym/lib/cms/capacity-profile";
import { PREFERENCE_KEYS } from "payload/shared";
import { z } from "zod";

import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isString,
} from "../../lib/value-guards";

import type { JsonBodyValue } from "../../lib/value-guards";
import type {
  CollectionAfterReadHook,
  CollectionBeforeChangeHook,
  SanitizedConfig,
} from "payload";

const requestBody = z.json().optional();

type Preference = { id: string | number; key?: string; value?: JsonBodyValue };

export const listPreferenceKey = (slug: string) => `collection-${slug}`;

export function isRowCount(value: JsonBodyValue): boolean {
  const rows = Number(value);

  return (
    Number.isSafeInteger(rows) &&
    rows > 0 &&
    withinBudget("studio.listRows", rows).ok
  );
}

export function boundedRowCount(value: JsonBodyValue): number {
  const rows = isRowCount(value) ? value : budgetLimit("studio.listRows");

  if (!isRowCount(rows)) {
    throw new Error(
      "The row budget for Web Studio lists is not a whole number.",
    );
  }

  return Number(rows);
}

function boundedList(value: JsonBodyValue): JsonBodyValue {
  return isJsonBodyRecord(value) && value.limit !== undefined
    ? { ...value, limit: boundedRowCount(value.limit) }
    : value;
}

function boundedBody(body: JsonBodyValue): JsonBodyValue {
  return isJsonBodyRecord(body) && Boolean(body.value)
    ? { ...body, value: boundedList(body.value) }
    : boundedList(body);
}

const readNewestPins: CollectionAfterReadHook<Preference> = ({ doc }) => {
  const { key, value } = doc;

  if (
    !key?.endsWith(PREFERENCE_KEYS.PINNED_DOCUMENTS) ||
    !isJsonBodyRecord(value) ||
    !isJsonBodyArray(value.items) ||
    value.items.length === 0
  ) {
    return doc;
  }

  const items = value.items.slice(0, boundedRowCount(value.items.length));

  return { ...doc, value: { ...value, items } };
};

export function keepListsWithinBudget(config: SanitizedConfig) {
  const preferences = config.collections.find(
    ({ slug }) => slug === "payload-preferences",
  );

  if (!preferences) {
    throw new Error("Missing Web Studio preferences");
  }

  const lists = new Set(
    config.collections.map(({ slug }) => listPreferenceKey(slug)),
  );

  const saveBoundedList: CollectionBeforeChangeHook<Preference> = ({ data }) =>
    data.key && lists.has(data.key)
      ? { ...data, value: boundedList(data.value) }
      : data;

  preferences.hooks = {
    ...preferences.hooks,
    afterRead: [...(preferences.hooks.afterRead ?? []), readNewestPins],
    beforeChange: [...(preferences.hooks.beforeChange ?? []), saveBoundedList],
  };

  for (const endpoint of preferences.endpoints === false
    ? []
    : preferences.endpoints) {
    if (endpoint.path !== "/:key" || endpoint.method !== "post") {
      continue;
    }

    const save = endpoint.handler;

    endpoint.handler = async (req) => {
      const key = req.routeParams?.key;

      if (isString(key) && lists.has(key)) {
        const body = boundedBody(requestBody.parse(await req.json?.()));
        req.json = async () => body;
      }

      return await save(req);
    };
  }

  return config;
}
