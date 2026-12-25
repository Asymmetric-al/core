"use client";

import type { ListAnswer } from "@asym/api/admin/imports-migration/import-list-answer";
import {
  importsFound,
  LIST_WORDS,
} from "@asym/api/admin/imports-migration/import-list-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { listKey, readImports } from "../import-page/import-api";
import { Problem, TryAgain } from "../import-page/parts";
import { ImportsTable } from "./imports-table";
import { useListAddress } from "./list-address";
import { ListFilters } from "./list-filters";
import { NoImports, NoMatch } from "./no-imports";

const saidOf = ({ any, total }: ListAnswer): string => {
  if (!any) {
    return LIST_WORDS.empty;
  }

  return total === 0 ? LIST_WORDS.noMatch : importsFound(total);
};

export function ImportsList() {
  const announce = useStatusAnnouncer();
  const summary = useRef<HTMLParagraphElement>(null);
  const address = useListAddress();

  const list = useQuery({
    queryKey: listKey(address.query),
    queryFn: async ({ signal }) => await readImports(address.query, signal),
    placeholderData: (previous) => previous,
    staleTime: 0,
    gcTime: 0,
  });

  const { data } = list;
  const isLoading = list.isPending || list.isPlaceholderData;
  const said = isLoading || data === undefined ? "" : saidOf(data);

  useEffect(() => {
    announce(said);
  }, [announce, said]);

  if (list.isError) {
    return (
      <Problem error={list.error} otherwise={LIST_WORDS.notLoaded}>
        <TryAgain query={list} />
      </Problem>
    );
  }

  if (data !== undefined && !data.any && !isLoading) {
    return <NoImports offered={data.offered} />;
  }

  const clear = () => {
    summary.current?.focus();
    address.clear();
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {data === undefined ? null : (
        <ListFilters
          options={data.filters}
          filters={address.filters}
          isFiltered={address.isFiltered}
          onChange={address.change}
          onClear={clear}
        />
      )}
      <p
        ref={summary}
        tabIndex={-1}
        className="text-sm text-muted-foreground outline-none"
      >
        {isLoading ? LIST_WORDS.loading : importsFound(data?.total ?? 0)}
      </p>
      {isLoading || data === undefined ? (
        <Skeleton className="h-40 w-full" aria-hidden="true" />
      ) : null}
      {!isLoading && data?.total === 0 ? <NoMatch onClear={clear} /> : null}
      {!isLoading && data !== undefined && data.total > 0 ? (
        <ImportsTable
          list={data}
          onTurn={(next) => {
            summary.current?.focus();
            address.turnTo(next);
          }}
        />
      ) : null}
    </div>
  );
}
