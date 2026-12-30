import type { InfiniteData } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { useEffectEvent, useLayoutEffect } from "react";

import { runDetached } from "@/lib/detached";

interface HideablePage {
  readonly rows: readonly unknown[];
  readonly nextAfterRow: number | null;
  readonly hidden?: boolean | undefined;
  readonly valuesHidden?: boolean | undefined;
}

type Pages<Page extends HideablePage> = InfiniteData<Page, unknown>;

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
  const page = known?.pages.find(saysHidden);

  return page === undefined
    ? known
    : {
        pages: [{ ...page, rows: [], nextAfterRow: null }],
        pageParams: [0],
      };
};

export function useSight({
  queryKey,
  sight,
  hidden,
  refresh,
}: {
  queryKey: readonly unknown[];
  sight: Sight;
  hidden: boolean;
  refresh: () => Promise<void>;
}) {
  const client = useQueryClient();
  const isMixed = sight === "mixed";
  const isNews = isMixed || (sight === "hidden" && !hidden);

  const drop = useEffectEvent(() => {
    client.setQueryData<Pages<HideablePage>>(queryKey, withoutRows);
  });

  const readImportAgain = useEffectEvent(() => {
    runDetached(refresh());
  });

  useLayoutEffect(() => {
    if (isMixed) {
      drop();
    }
  }, [isMixed]);

  useLayoutEffect(() => {
    if (isNews) {
      readImportAgain();
    }
  }, [isNews]);
}
