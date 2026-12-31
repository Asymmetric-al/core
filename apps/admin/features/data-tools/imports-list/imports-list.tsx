"use client";

import type { ListAnswer } from "@asym/api/admin/imports-migration/import-list-answer";
import {
  importsFound,
  LIST_WORDS,
} from "@asym/api/admin/imports-migration/import-list-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import { listKey, readImports } from "../import-page/import-api";
import { Problem, TryAgain } from "../import-page/parts";
import { ImportsRows } from "./imports-rows";
import { useListAddress } from "./list-address";
import { ListFilters } from "./list-filters";
import { NoImports, NoMatch } from "./no-imports";

const saidOf = ({ any, total }: ListAnswer): string => {
  if (!any) {
    return LIST_WORDS.empty;
  }

  return total === 0 ? LIST_WORDS.noMatch : importsFound(total);
};

export function ImportsList({ hidden }: { hidden: boolean }) {
  const announce = useStatusAnnouncer();
  const summary = useRef<HTMLParagraphElement>(null);
  const isTryingAgain = useRef(false);
  const [wasRefused, setWasRefused] = useState(false);
  const address = useListAddress();

  const showSummary = useCallback((line: HTMLParagraphElement | null) => {
    summary.current = line;

    if (line !== null && isTryingAgain.current) {
      isTryingAgain.current = false;
      line.focus();
    }
  }, []);

  const list = useQuery({
    queryKey: listKey(address.query, hidden),
    queryFn: async ({ signal }) => await readImports(address.query, signal),
    placeholderData: (previous, query) =>
      wasRefused || query?.queryKey[2] !== hidden ? undefined : previous,
    refetchOnWindowFocus: true,
    staleTime: 0,
    gcTime: 0,
  });

  const { data } = list;
  const isLoading = list.isPending || list.isPlaceholderData;
  const isRefused = list.isError || (wasRefused && isLoading);

  if (isRefused !== wasRefused) {
    setWasRefused(isRefused);
  }

  const said = isLoading || data === undefined ? "" : saidOf(data);

  useEffect(() => {
    announce(said);
  }, [announce, said]);

  if (list.isError) {
    return (
      <Problem error={list.error} otherwise={LIST_WORDS.notLoaded}>
        <TryAgain
          query={{
            refetch: async () => {
              isTryingAgain.current = true;

              return await list.refetch();
            },
          }}
        />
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
        ref={showSummary}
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
        <ImportsRows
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
