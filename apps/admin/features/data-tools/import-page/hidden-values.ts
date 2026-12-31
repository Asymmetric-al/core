import type { InfiniteData } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { useEffectEvent, useLayoutEffect, useRef } from "react";

import { resultRowsKey } from "./import-api";

import { runDetached } from "@/lib/detached";

interface HideablePage {
  readonly rows: readonly unknown[];
  readonly nextAfterRow: number | string | null;
  readonly hidden?: boolean | undefined;
  readonly valuesHidden?: boolean | undefined;
}

type Pages<Page extends HideablePage> = InfiniteData<Page>;

export type Sight = "open" | "hidden" | "mixed";

export const saysHidden = ({ hidden, valuesHidden }: HideablePage) =>
  hidden === true || valuesHidden === true;

export function sightOf(pages: readonly HideablePage[]): Sight {
  if (!pages.some(saysHidden)) {
    return "open";
  }

  return pages.every(saysHidden) ? "hidden" : "mixed";
}

const withoutRows = <Page extends HideablePage>(
  known: Pages<Page> | undefined,
): Pages<Page> | undefined => {
  if (known === undefined || known.pages.every(saysHidden)) {
    return known;
  }

  const page = known.pages.find(saysHidden);

  return page === undefined
    ? { pages: [], pageParams: [] }
    : {
        pages: [{ ...page, rows: [], nextAfterRow: null }],
        pageParams: known.pageParams.slice(0, 1),
      };
};

export function useSight({
  importId,
  sight,
  hidden,
  refresh,
}: {
  importId: string;
  sight: Sight;
  hidden: boolean;
  refresh: () => Promise<void>;
}) {
  const client = useQueryClient();
  const asked = useRef(false);

  const clearAndRefresh = useEffectEvent(() => {
    const lists = { queryKey: resultRowsKey(importId, hidden) };

    runDetached(client.cancelQueries(lists));
    client.setQueriesData<Pages<HideablePage>>(lists, withoutRows);
    runDetached(refresh());
  });

  useLayoutEffect(() => {
    const changed = sight === "hidden" && !hidden;
    const mixed = sight === "mixed";
    const shouldRefresh = mixed || (changed && !asked.current);
    asked.current = mixed || changed;

    if (shouldRefresh) {
      clearAndRefresh();
    }
  }, [sight, hidden]);
}
