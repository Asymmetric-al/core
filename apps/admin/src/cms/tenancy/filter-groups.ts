import { z } from "zod";

import type {
  CollectionBeforeOperationHook,
  SanitizedConfig,
  Where,
} from "payload";

const isGroup = (key: string) => ["and", "or"].includes(key.toLowerCase());

export const listFilter = z.record(z.string(), z.unknown());
const listGroup = z.array(z.unknown());

type ListFilter = z.infer<typeof listFilter>;

function compactGroup(key: string, entries: unknown[]): ListFilter {
  const children = entries.flatMap((entry) => {
    const child = listFilter.safeParse(entry);
    const fields = child.success ? Object.entries(child.data) : [];
    const [field] = fields;

    if (fields.length === 1 && field?.[0].toLowerCase() === key.toLowerCase()) {
      const nested = listGroup.safeParse(field[1]);

      if (nested.success) {
        return nested.data;
      }
    }

    return [entry];
  });

  if (children.length === 1) {
    const only = listFilter.safeParse(children[0]);

    if (only.success) {
      return only.data;
    }
  }

  return { [key]: children };
}

export function separateFilterGroups(where: Where): Where;
export function separateFilterGroups(where: ListFilter): ListFilter;
export function separateFilterGroups(where: ListFilter): ListFilter {
  const conditions = Object.entries(where).map(([key, condition]) => {
    const group = isGroup(key) ? listGroup.safeParse(condition) : null;

    if (group?.success) {
      return compactGroup(
        key,
        group.data.map((entry) => {
          const nested = listFilter.safeParse(entry);

          return nested.success ? separateFilterGroups(nested.data) : entry;
        }),
      );
    }

    return { [key]: condition };
  });

  const [only] = conditions;

  if (conditions.length === 1 && only) {
    return only;
  }

  return Object.keys(where).some(isGroup)
    ? compactGroup("and", conditions)
    : where;
}

export const applyEveryFilterGroup: CollectionBeforeOperationHook = ({
  args,
}) => {
  if ("where" in args && args.where) {
    args.where = separateFilterGroups(args.where);
  }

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
        applyEveryFilterGroup,
      ],
    };
  }

  return config;
}
