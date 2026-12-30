import {
  PAGE_WORDS,
  REVIEW_WORDS,
  rowName,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { Problem, TryAgain } from "./parts";
import { askAgain } from "./polling";

import { runDetached } from "@/lib/detached";

interface RowPage {
  readonly rows: readonly { readonly row: number }[];
  readonly nextAfterRow: number | null;
  readonly notOpen: { readonly label: string } | null;
}

export function useRowPages<Page extends RowPage>({
  queryKey,
  keepPreviousRows = false,
  read,
}: {
  queryKey: readonly unknown[];
  keepPreviousRows?: boolean;
  read: (afterRow: number, signal: AbortSignal) => Promise<Page>;
}) {
  return useInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => await read(pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: ({ nextAfterRow }) => nextAfterRow,
    placeholderData: keepPreviousRows ? keepPreviousData : undefined,
    retry: askAgain,
    gcTime: 0,
  });
}

export function RowList<Row extends { readonly row: number }>({
  label,
  pages,
  rows,
  refetch = pages.refetch,
  children,
}: {
  label: string;
  pages: ReturnType<typeof useRowPages>;
  rows: readonly Row[];
  refetch?: () => Promise<object> | Promise<void>;
  children: (row: Row) => ReactNode;
}) {
  if (pages.isPending) {
    return (
      <div role="status" aria-label={PAGE_WORDS.loading}>
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  const notOpen = pages.data?.pages.at(-1)?.notOpen;

  return (
    <div className="flex flex-col gap-3">
      {rows.length === 0 ? null : (
        <ul aria-label={label} className="flex flex-col divide-y text-sm">
          {rows.map((each) => (
            <li key={each.row} className="flex min-w-0 flex-col gap-2 py-4">
              <h5
                tabIndex={-1}
                data-row={each.row}
                className="w-fit rounded-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {rowName(each.row)}
              </h5>
              {children(each)}
            </li>
          ))}
        </ul>
      )}
      <Problem error={pages.error} otherwise={PAGE_WORDS.notLoaded}>
        <TryAgain query={{ refetch }} />
      </Problem>
      {pages.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          aria-disabled={pages.isFetching ? true : undefined}
          onClick={() => {
            if (!pages.isFetching) {
              runDetached(pages.fetchNextPage());
            }
          }}
        >
          {REVIEW_WORDS.showMore}
        </Button>
      ) : null}
      {notOpen ? <p className="text-sm">{notOpen.label}</p> : null}
    </div>
  );
}
