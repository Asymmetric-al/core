import {
  matchQuery,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  InfiniteData,
  QueryFunctionContext,
  QueryKey,
} from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { runDetached } from "../_lib/route-guards";
import { useSingleFlight } from "../contributions/single-flight";
import { FIELD_ACCOUNTS_QUERY_KEY } from "./field-accounts-api";
import { loadSupportSources, setSupportSources } from "./support-sources-api";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import type {
  SetSupportSources,
  SourceRef,
  SourcesAsked,
} from "./support-sources-api";
import type {
  SupportSource,
  SupportSourcesAnswer,
} from "@asym/api/field-accounts/support-source-answer";

const FIRST_PAGE: SourceRef | null = null;

const SOURCES_KEY = [...FIELD_ACCOUNTS_QUERY_KEY, "support-sources"] as const;

const everything = (sources: SupportSource[]) => sources;

export function useSupportSources(
  asked: SourcesAsked,
  visibleOf: (sources: SupportSource[]) => SupportSource[] = everything,
) {
  const queryClient = useQueryClient();
  const queryHash = JSON.stringify(asked);
  const [endedFor, setEndedFor] = useState("");
  const latest = useRef(asked);

  useEffect(() => {
    latest.current = asked;
  });

  const query = useInfiniteQuery({
    queryKey: [...SOURCES_KEY, asked],
    initialPageParam: FIRST_PAGE,
    queryFn: ({
      pageParam,
      signal,
    }: QueryFunctionContext<QueryKey, SourceRef | null>) =>
      loadSupportSources(asked, pageParam, signal),
    getNextPageParam: (page) =>
      page.hasMore ? page.sources.at(-1) : undefined,
    retry: false,
  });

  const visibleIn = (pages: SupportSourcesAnswer[] = []) =>
    visibleOf(pages.flatMap((page) => page.sources));

  const sources = visibleIn(query.data?.pages);
  const shown = sources.length;
  const items = useRef<HTMLDivElement>(null);
  const firstNew = useRef<number | null>(null);

  useEffect(() => {
    if (firstNew.current === null || firstNew.current >= shown) {
      return;
    }

    const added = items.current?.children.item(firstNew.current);
    firstNew.current = null;

    if (added instanceof HTMLElement) {
      added.focus();
    }
  }, [shown]);

  const lastRead = () => {
    const state = queryClient.getQueryState<InfiniteData<SupportSourcesAnswer>>(
      [...SOURCES_KEY, latest.current],
    );

    return state?.status === "success" ? visibleIn(state.data?.pages) : [];
  };

  const showMore = async () => {
    firstNew.current = shown;
    setEndedFor("");

    let read = await query.fetchNextPage();

    while (
      read.hasNextPage &&
      !read.isFetchNextPageError &&
      visibleIn(read.data?.pages).length === shown
    ) {
      read = await read.fetchNextPage();
    }

    if (visibleIn(read.data?.pages).length === shown) {
      firstNew.current = null;

      if (!read.hasNextPage && !read.isFetchNextPageError) {
        setEndedFor(queryHash);
        items.current?.focus();
      }
    }
  };

  return {
    query,
    sources,
    items,
    showMore,
    lastRead,
    ended: endedFor === queryHash && !query.hasNextPage,
  };
}

export type SupportSourcesReading = ReturnType<typeof useSupportSources>;

type Draft = Omit<SetSupportSources, "commandId">;

const contentOf = ({ legalEntityId, supportAssignmentId, sources }: Draft) =>
  JSON.stringify([legalEntityId, supportAssignmentId, sources]);

export function useSetSources({
  supportAssignmentId,
  onSaved,
  onRefused,
}: {
  supportAssignmentId: string;
  onSaved: (draft: Draft) => void;
  onRefused: (failure: Error) => void;
}) {
  const queryClient = useQueryClient();
  const unanswered = useRef<SetSupportSources | null>(null);
  const flight = useSingleFlight();

  const readAgain = () =>
    queryClient.invalidateQueries({ queryKey: FIELD_ACCOUNTS_QUERY_KEY });

  const readOwnListAgain = () => {
    const own = {
      queryKey: [...SOURCES_KEY, { list: "assignment", supportAssignmentId }],
    };

    runDetached(
      queryClient.invalidateQueries({
        queryKey: FIELD_ACCOUNTS_QUERY_KEY,
        predicate: (query) => !matchQuery(own, query),
      }),
    );

    return queryClient.invalidateQueries(own);
  };

  const { mutate, reset, error, isPending } = useMutation({
    mutationFn: (draft: Draft) => {
      const last = unanswered.current;

      const command =
        last && contentOf(last) === contentOf(draft)
          ? last
          : { ...draft, commandId: crypto.randomUUID() };

      unanswered.current = command;

      return setSupportSources(command);
    },
    onSuccess: async (_saved, draft) => {
      unanswered.current = null;
      await readOwnListAgain();
      onSaved(draft);
    },
    onError: async (failure) => {
      if (isUnknownOutcome(failure)) {
        await readAgain();

        return;
      }

      unanswered.current = null;
      await readAgain();
      onRefused(failure);
    },
    onSettled: flight.settle,
  });

  return {
    save: (draft: Draft) => flight.start(() => mutate(draft)),
    reset,
    error,
    isPending,
  };
}
