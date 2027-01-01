import { z } from "zod";

import type {
  CollectionBeforeOperationHook,
  SanitizedConfig,
  Where,
} from "payload";

const isGroup = (key: string) => ["and", "or"].includes(key.toLowerCase());

export const listFilter = z.record(z.string(), z.unknown());
const listGroup = z.array(listFilter);

type ListFilter = z.infer<typeof listFilter>;

function compactGroup(key: string, entries: ListFilter[]): ListFilter {
  const children = entries.flatMap((entry) => {
    const fields = Object.entries(entry);
    const [field] = fields;

    if (fields.length === 1 && field?.[0].toLowerCase() === key.toLowerCase()) {
      const nested = listGroup.safeParse(field[1]);

      if (nested.success) {
        return nested.data;
      }
    }

    return [entry];
  });

  if (children.length === 1 && children[0]) {
    return children[0];
  }

  return { [key]: children };
}

function compactFilter(where: ListFilter): ListFilter {
  const conditions = Object.entries(where).map(([key, condition]) => {
    const group = isGroup(key) ? listGroup.safeParse(condition) : null;

    if (group?.success) {
      return compactGroup(key, group.data.map(compactFilter));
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

function grouping(where: ListFilter): "mixed" | "plain" | "unreadable" {
  const keys = Object.keys(where);
  let mixed = false;

  for (const key of keys.filter(isGroup)) {
    const group = listGroup.safeParse(where[key]);

    if (!group.success) {
      return "unreadable";
    }

    const children = new Set(group.data.map(grouping));

    if (children.has("unreadable")) {
      return "unreadable";
    }

    mixed ||= keys.length > 1 || children.has("mixed");
  }

  return mixed ? "mixed" : "plain";
}

export function separateFilterGroups(where: Where): Where;
export function separateFilterGroups(where: ListFilter): ListFilter;
export function separateFilterGroups(where: ListFilter): ListFilter {
  return grouping(where) === "mixed" ? compactFilter(where) : where;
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
