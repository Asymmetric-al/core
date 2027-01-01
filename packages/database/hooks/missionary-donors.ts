"use client";

import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";

import { ownApiFetch } from "@asym/database/own-api";

import { isFinalAnswer } from "../command-keys";
import { runDetached } from "../detached";
import { useInterruptedRead, wasReadInterrupted } from "../interrupted-read";
import {
  isTransientLoadFailure,
  readKeptLoad,
  useListLoadOptions,
} from "../load-failure";
import { partnerListPageAt } from "../partner-page";
import {
  isWorkerRecordNotSetUpError,
  readRouteRefusal,
} from "../worker-record-state";

import type {
  PartnerListPage as MissionaryDonorRowsPage,
  PartnerRow as MissionaryDonorRow,
} from "../partner-page";
import type {
  FetchNextPageOptions,
  InfiniteData,
  Query,
} from "@tanstack/react-query";

/**
 * Missionary "Partners" donor rows.
 *
 * This hook fetches the server-redacted endpoint
 * `GET /api/missionary/donors` (`@asym/api/missionary-portal/donors`). It must
 * not read the raw `donors` table client-side: anonymous donor identity is
 * stripped server-side before data reaches the browser.
 */

export type {
  NamedPartnerRow as MissionaryNamedDonorRow,
  PartnerActivity as MissionaryDonorActivity,
  PartnerAddress as MissionaryDonorAddress,
  PartnerRecurringGift as MissionaryRecurringDonation,
  PartnerRow as MissionaryDonorRow,
} from "../partner-page";

const MISSIONARY_DONOR_PAGE_SIZE = 50;
const MISSIONARY_DONOR_STALE_MS = 30_000;
const AUTOMATIC_RESTARTS = 2;

type RosterData = InfiniteData<MissionaryDonorRowsPage>;

type RosterQuery = Query<MissionaryDonorRowsPage, Error, RosterData>;

export type UpdateRemovalMessage = "none" | "unnamed" | "named";

interface AccessAttempt {
  sequence: number;
  removed: boolean;
  rowAtRetry?: MissionaryDonorRow;
}

interface AccessChanges {
  latestStarted?: AccessAttempt;
  latestConfirmed: number;
  pending: number;
}

const accessChangesByRoster = new WeakMap<
  RosterQuery,
  Map<string, AccessChanges>
>();

const nextPageFailures = new WeakSet<Error>();

const CONNECTION_LOST =
  "Your connection was lost. Your partners will be back once they can be loaded.";

function readsNextPage(cached: RosterQuery) {
  return cached.state.fetchMeta?.fetchMore?.direction === "forward";
}

function isRosterOutdated(cached: RosterQuery) {
  const { error, fetchStatus } = cached.state;

  return (
    wasReadInterrupted(cached) ||
    (fetchStatus === "paused" && !readsNextPage(cached)) ||
    (error !== null && !readsNextPage(cached) && !nextPageFailures.has(error))
  );
}

function newestAnswers(pages: MissionaryDonorRowsPage[] = []) {
  const newest = new Map<
    string,
    { row: MissionaryDonorRow; isFirstMark: boolean }
  >();

  for (const page of pages) {
    const isFirstMark = page.listMark === pages[0]?.listMark;

    for (const row of page.donors) {
      newest.set(row.id, { row, isFirstMark });
    }
  }

  return newest;
}

function findDonor(cached: RosterQuery, donorId: string) {
  return newestAnswers(cached.state.data?.pages).get(donorId);
}

function changedBetweenPages(pages: MissionaryDonorRowsPage[] = []) {
  return pages.some((page) => page.listMark !== pages[0]?.listMark);
}

async function fetchMissionaryDonorRowsPage(
  offset: number,
  signal: AbortSignal,
): Promise<MissionaryDonorRowsPage> {
  const searchParams = new URLSearchParams({
    limit: String(MISSIONARY_DONOR_PAGE_SIZE),
    offset: String(offset),
  });

  const response = await ownApiFetch(`/api/missionary/donors?${searchParams}`, {
    headers: { accept: "application/json" },
    signal,
  });

  if (!response.ok) {
    const refusal = await readRouteRefusal(
      response,
      `Failed to load donors (${response.status})`,
    );

    throw Object.assign(new Error(refusal.error), {
      status: response.status,
      code: refusal.code,
    });
  }

  const body = partnerListPageAt(offset).safeParse(
    await response.json().catch(() => null),
  );

  if (!body.success) {
    throw new Error("Could not read your partners.", { cause: body.error });
  }

  return body.data;
}

export function useMissionaryDonorRows(
  missionaryId: string | null | undefined,
) {
  const client = useQueryClient();

  const queryKey = useMemo(
    () => ["donors", "missionary", missionaryId ?? null, "redacted"],
    [missionaryId],
  );

  const options = infiniteQueryOptions({
    ...useListLoadOptions(queryKey),
    queryKey,
    queryFn: ({ pageParam, signal }) =>
      fetchMissionaryDonorRowsPage(pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.nextOffset ?? undefined,
    enabled: Boolean(missionaryId),
    staleTime: MISSIONARY_DONOR_STALE_MS,
    refetchOnWindowFocus: true,
    structuralSharing: false,
  });

  const query = useInfiniteQuery(options);

  const resetAfterRefusal = useCallback(
    () => client.resetQueries({ queryKey, exact: true }),
    [client, queryKey],
  );

  const refetchInBackground = () =>
    client.infiniteQuery({ ...options, staleTime: 0 });

  const refetchIfStale = async () => {
    if (
      query.data &&
      Date.now() - query.dataUpdatedAt >= MISSIONARY_DONOR_STALE_MS
    ) {
      await refetchInBackground();
    }
  };

  const roster = { queryKey, exact: true };

  const findRoster = () =>
    client.getQueryCache().find<MissionaryDonorRowsPage, Error, RosterData>({
      queryKey: roster.queryKey,
      exact: roster.exact,
    });

  const kept = readKeptLoad(query);
  const cachedRoster = kept.data ? findRoster() : undefined;

  const isNextPage = cachedRoster !== undefined && readsNextPage(cachedRoster);

  const wasInterrupted = useInterruptedRead(
    cachedRoster,
    query.isPaused && !isNextPage,
  );

  const isOutdated =
    cachedRoster !== undefined && isRosterOutdated(cachedRoster);

  const loadedPages = kept.data?.pages;
  const pages = isOutdated ? undefined : loadedPages;

  useEffect(() => {
    if (query.isFetchNextPageError) {
      nextPageFailures.add(query.error);
    }
  }, [query.isFetchNextPageError, query.error]);

  let { loadError } = kept;

  if (isOutdated) {
    const cannotConnect = wasInterrupted || query.error instanceof TypeError;
    loadError =
      (cannotConnect ? null : query.error) ?? new Error(CONNECTION_LOST);
  }

  const automaticRestarts = useRef(0);
  const [leftChanged, setLeftChanged] = useState<typeof pages>();
  const changed = changedBetweenPages(pages);
  const listChanged = changed && leftChanged === pages;
  const settling = changed && !listChanged && !query.error;

  const checkRead = useEffectEvent((read: typeof pages) => {
    const used = automaticRestarts.current;
    automaticRestarts.current = 0;

    if (!changedBetweenPages(read)) {
      return;
    }

    if (used === AUTOMATIC_RESTARTS) {
      setLeftChanged(read);

      return;
    }

    automaticRestarts.current = used + 1;
    refetchInBackground().catch(() => {
      automaticRestarts.current = 0;
    });
  });

  useEffect(() => checkRead(pages), [pages]);

  const { data, leftOut } = useMemo(() => {
    const sameMark: MissionaryDonorRow[] = [];
    const otherMark: MissionaryDonorRow[] = [];

    for (const { row, isFirstMark } of newestAnswers(pages).values()) {
      (isFirstMark ? sameMark : otherMark).push(row);
    }

    return { data: sameMark, leftOut: otherMark };
  }, [pages]);

  function setCachedUpdateRemoval(
    cached: RosterQuery,
    donorId: string,
    removed: boolean,
  ) {
    if (
      !cached.state.data ||
      isWorkerRecordNotSetUpError(cached.state.error) ||
      (cached.state.error !== null &&
        !isTransientLoadFailure(cached.state.error))
    ) {
      return;
    }

    cached.setState({
      data: {
        ...cached.state.data,
        pages: cached.state.data.pages.map((page) => ({
          ...page,
          donors: page.donors.map((row) =>
            row.id === donorId && !row.is_anonymous
              ? { ...row, updates_removed: removed }
              : row,
          ),
        })),
      },
    });
  }

  async function readAgainOrWait(cached: RosterQuery) {
    let unsubscribe: (() => void) | undefined;

    const waitsForConnection = new Promise<void>((resolve) => {
      unsubscribe = client.getQueryCache().subscribe(() => {
        if (cached.state.fetchStatus === "paused") {
          resolve();
        }
      });
    });

    try {
      await Promise.race([
        client.invalidateQueries(roster),
        waitsForConnection,
      ]);
    } finally {
      unsubscribe?.();
    }
  }

  function beginUpdateRemoval(donorId: string, removed: boolean) {
    const cached = findRoster();

    if (!cached) {
      return null;
    }

    const changes =
      accessChangesByRoster.get(cached) ?? new Map<string, AccessChanges>();

    const order: AccessChanges = changes.get(donorId) ?? {
      latestConfirmed: 0,
      pending: 0,
    };

    const previous = order.latestStarted;

    const attempt: AccessAttempt = {
      sequence: (previous?.sequence ?? 0) + 1,
      removed,
    };

    if (previous?.removed === removed) {
      previous.rowAtRetry = findDonor(cached, donorId)?.row;
    }

    accessChangesByRoster.set(cached, changes);
    changes.set(donorId, order);
    order.latestStarted = attempt;
    order.pending += 1;

    return async (answer: {
      ok: boolean;
      status?: number;
    }): Promise<UpdateRemovalMessage> => {
      try {
        if (
          findRoster() !== cached ||
          attempt.sequence < order.latestConfirmed
        ) {
          return "none";
        }

        const latest = attempt === order.latestStarted;
        const notSaved = latest ? "unnamed" : "none";

        if (
          !answer.ok &&
          answer.status !== undefined &&
          isFinalAnswer(answer.status)
        ) {
          return notSaved;
        }

        runDetached(
          cached.cancel(
            cached.isActive() ? { silent: true } : { revert: true },
          ),
        );

        if (!answer.ok) {
          runDetached(client.invalidateQueries(roster));

          return notSaved;
        }

        order.latestConfirmed = attempt.sequence;

        if (
          latest ||
          (attempt.rowAtRetry &&
            attempt.rowAtRetry === findDonor(cached, donorId)?.row)
        ) {
          setCachedUpdateRemoval(cached, donorId, removed);
        }

        await readAgainOrWait(cached);

        if (attempt !== order.latestStarted || findRoster() !== cached) {
          return "none";
        }

        if (cached.state.data && isRosterOutdated(cached)) {
          return "unnamed";
        }

        const current = findDonor(cached, donorId);

        if (!current || (current.row.updates_removed ?? removed) !== removed) {
          return "none";
        }

        return current.isFirstMark && !current.row.is_anonymous
          ? "named"
          : "unnamed";
      } finally {
        order.pending -= 1;

        if (order.pending === 0) {
          changes.delete(donorId);
        }
      }
    };
  }

  const { fetchNextPage, hasNextPage, isFetchingNextPage, refetch } = query;

  const loadMore = useCallback(
    async (fetchOptions?: FetchNextPageOptions) => {
      if (settling || isOutdated) {
        return;
      }

      if (listChanged) {
        await refetch(fetchOptions);

        return;
      }

      if (!hasNextPage || isFetchingNextPage) {
        return;
      }

      await fetchNextPage(fetchOptions);
    },
    [
      fetchNextPage,
      hasNextPage,
      isFetchingNextPage,
      isOutdated,
      listChanged,
      refetch,
      settling,
    ],
  );

  return {
    data,
    leftOut,
    pageCount: loadedPages?.length ?? 0,
    isOutdated,
    isSettled: !changed && !isOutdated,
    hasMore: hasNextPage || changed,
    isLoadingMore:
      isFetchingNextPage || settling || (listChanged && query.isFetching),
    listChanged,
    loadMore,
    beginUpdateRemoval,
    /**
     * Nothing has loaded and a load is running or waiting. Offline, a load
     * with nothing cached waits for the connection: pending and paused, not
     * TanStack's `isLoading`, yet it has not answered.
     */
    isLoading: query.isLoading || (query.isPending && query.isPaused),
    error: loadError,
    loadMoreFailed:
      kept.data !== undefined &&
      !isOutdated &&
      (query.isError || (query.isPaused && isNextPage)),
    isFetching: query.isFetching,
    dataUpdatedAt: query.dataUpdatedAt,
    refetch,
    resetAfterRefusal,
    refetchInBackground,
    refetchIfStale,
  };
}
