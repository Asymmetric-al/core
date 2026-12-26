import { createSerializer, parseAsString, useQueryStates } from "nuqs";
import type { inferParserType } from "nuqs";
import { useCallback } from "react";

import { runDetached } from "@/lib/detached";

const FILTERS = {
  attention: parseAsString,
  kind: parseAsString,
  status: parseAsString,
  person: parseAsString,
  from: parseAsString,
  to: parseAsString,
};

const PARTS = { ...FILTERS, page: parseAsString, size: parseAsString };

const NO_FILTER = {
  attention: null,
  kind: null,
  status: null,
  person: null,
  from: null,
  to: null,
} satisfies Record<keyof typeof FILTERS, null>;

const addressOf = createSerializer(PARTS);

export type Filters = inferParserType<typeof FILTERS>;

export interface Turn {
  readonly page: number;
  readonly size?: number;
}

export function useListAddress() {
  const [{ page, size, ...filters }, write] = useQueryStates(PARTS, {
    history: "push",
  });

  const change = useCallback(
    (changed: Partial<Filters>) => {
      runDetached(write({ ...changed, page: null }));
    },
    [write],
  );

  const clear = useCallback(() => {
    change(NO_FILTER);
  }, [change]);

  const turnTo = useCallback(
    ({ page: next, size: rows }: Turn) => {
      runDetached(
        write({
          page: next === 1 ? null : `${next}`,
          ...(rows !== undefined && { size: `${rows}` }),
        }),
      );
    },
    [write],
  );

  return {
    query: addressOf({ ...filters, page, size }),
    filters,
    isFiltered: Object.values(filters).some((value) => value !== null),
    change,
    clear,
    turnTo,
  };
}
