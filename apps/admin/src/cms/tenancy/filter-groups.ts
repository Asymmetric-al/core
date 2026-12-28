import { isPlainObject } from "../../../lib/value-guards";

import type {
  CollectionBeforeOperationHook,
  SanitizedConfig,
  Where,
} from "payload";

const isGroup = (key: string) => ["and", "or"].includes(key.toLowerCase());

export function separateFilterGroups(where: Where): Where {
  const conditions = Object.entries(where).map(([key, condition]): Where => {
    if (isGroup(key) && Array.isArray(condition)) {
      return {
        [key]: condition.map((entry) =>
          isPlainObject(entry) ? separateFilterGroups(entry) : entry,
        ),
      };
    }

    return { [key]: condition };
  });

  const [only] = conditions;

  if (conditions.length === 1 && only) {
    return only;
  }

  return Object.keys(where).some(isGroup) ? { and: conditions } : where;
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
        applyEveryFilterGroup,
        ...(collection.hooks?.beforeOperation ?? []),
      ],
    };
  }

  return config;
}
