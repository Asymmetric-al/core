import {
  PAGE_WORDS,
  REVIEW_WORDS,
  rowName,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { Problem } from "./parts";
import { askAgain } from "./polling";

import { runDetached } from "@/lib/detached";

interface RowPage<Row> {
  readonly rows: readonly Row[];
  readonly nextAfterRow: number | null;
}

export function RowList<Row extends { readonly row: number }>({
  label,
  queryKey,
  read,
  children,
}: {
  label: string;
  queryKey: readonly unknown[];
  read: (afterRow: number, signal: AbortSignal) => Promise<RowPage<Row>>;
  children: (row: Row) => ReactNode;
}) {
  const pages = useInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => await read(pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: ({ nextAfterRow }) => nextAfterRow,
    placeholderData: keepPreviousData,
    retry: askAgain,
  });

  if (pages.isPending) {
    return (
      <div role="status" aria-label={PAGE_WORDS.loading}>
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <ul aria-label={label} className="flex flex-col divide-y text-sm">
        {pages.data?.pages
          .flatMap(({ rows }) => rows)
          .map((each) => (
            <li key={each.row} className="flex flex-col gap-1 py-3">
              <span className="font-medium">{rowName(each.row)}</span>
              {children(each)}
            </li>
          ))}
      </ul>
      <Problem error={pages.error} otherwise={PAGE_WORDS.notLoaded} />
      {pages.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          aria-disabled={pages.isFetchingNextPage ? true : undefined}
          onClick={() => {
            runDetached(pages.fetchNextPage());
          }}
        >
          {REVIEW_WORDS.showMore}
        </Button>
      ) : null}
    </div>
  );
}
