"use client";

import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { readKeptLoad, useListLoadOptions } from "../load-failure";
import { readRouteRefusal } from "../worker-record-state";

import type { FetchNextPageOptions } from "@tanstack/react-query";

/**
 * Missionary "Partners" donor rows.
 *
 * This hook fetches the server-redacted endpoint
 * `GET /api/missionary/donors` (`@asym/api/missionary-portal/donors`). It must
 * not read the raw `donors` table client-side: anonymous donor identity is
 * stripped server-side before data reaches the browser.
 */

export interface MissionaryDonorActivity {
  id: string;
  type: string;
  date: string | null;
  title: string;
  description?: string;
  amount?: number | null;
  currency: string | null;
  status?: string;
  gift_type?: string;
  note?: string;
}

export interface MissionaryRecurringDonation {
  id: string;
  amount: number;
  currency: string | null;
  frequency: string;
  status: string;
  start_date: string | null;
  end_date?: string;
  next_payment_date?: string;
  total_paid: number;
  total_expected: number;
  payments_completed: number;
  payments_remaining: number;
}

export interface MissionaryDonorAddress {
  street?: string;
  street2?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
}

export interface MissionaryDonorRow {
  id: string;
  name: string;
  initials: string;
  type: "Individual" | "Organization" | "Church" | null;
  status: "Active" | "Lapsed" | "New" | "At Risk";
  total_given: number | null;
  last_gift_date: string | null;
  last_gift_amount: number | null;
  has_gift_history?: boolean | null;
  frequency: string;
  email: string;
  phone: string;
  mobile?: string;
  work_phone?: string;
  preferred_contact: "email" | "phone" | "text" | null;
  avatar_url?: string;
  location: string;
  address: MissionaryDonorAddress;
  work_address?: MissionaryDonorAddress;
  website?: string;
  organization?: string;
  title?: string;
  joined_date: string;
  birthday?: string;
  anniversary?: string;
  spouse?: string;
  notes?: string;
  tags: string[];
  score: number;
  activities: MissionaryDonorActivity[];
  recurring_donations: MissionaryRecurringDonation[];
  has_active_pledge: boolean;
  /** True when the row is redacted because the donor is anonymous to this missionary. */
  is_anonymous?: boolean;
}

interface MissionaryDonorRowsPage {
  donors: MissionaryDonorRow[];
  hasMore: boolean;
  nextOffset: number | null;
}

const addressSchema = z.looseObject({
  street: z.string().optional(),
  street2: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  zip: z.string().optional(),
  country: z.string().optional(),
});

const activitySchema = z.looseObject({
  id: z.string(),
  type: z.string(),
  date: z.string().nullable(),
  title: z.string(),
  description: z.string().optional(),
  amount: z.number().nullish(),
  currency: z.string().nullable(),
  status: z.string().optional(),
  gift_type: z.string().optional(),
  note: z.string().optional(),
});

const recurringDonationSchema = z.looseObject({
  id: z.string(),
  amount: z.number(),
  currency: z.string().nullable(),
  frequency: z.string(),
  status: z.string(),
  start_date: z.string().nullable(),
  end_date: z.string().optional(),
  next_payment_date: z.string().optional(),
  total_paid: z.number(),
  total_expected: z.number(),
  payments_completed: z.number(),
  payments_remaining: z.number(),
});

const partnerSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  initials: z.string(),
  type: z.enum(["Individual", "Organization", "Church"]).nullable(),
  status: z.enum(["Active", "Lapsed", "New", "At Risk"]),
  total_given: z.number().nullable(),
  last_gift_date: z.string().nullable(),
  last_gift_amount: z.number().nullable(),
  has_gift_history: z.boolean().nullish(),
  frequency: z.string(),
  email: z.string(),
  phone: z.string(),
  mobile: z.string().optional(),
  work_phone: z.string().optional(),
  preferred_contact: z.enum(["email", "phone", "text"]).nullable(),
  avatar_url: z.string().optional(),
  location: z.string(),
  address: addressSchema,
  work_address: addressSchema.optional(),
  website: z.string().optional(),
  organization: z.string().optional(),
  title: z.string().optional(),
  joined_date: z.string(),
  birthday: z.string().optional(),
  anniversary: z.string().optional(),
  spouse: z.string().optional(),
  notes: z.string().optional(),
  tags: z.array(z.string()),
  score: z.number(),
  activities: z.array(activitySchema),
  recurring_donations: z.array(recurringDonationSchema),
  has_active_pledge: z.boolean(),
  is_anonymous: z.boolean().optional(),
});

const partnersPageSchema = z.looseObject({
  donors: z.array(partnerSchema).nullish(),
  hasMore: z.boolean().nullish(),
  nextOffset: z.number().nullable().catch(null),
});

const MISSIONARY_DONOR_PAGE_SIZE = 50;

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

  const body = partnersPageSchema.safeParse(
    await response.json().catch(() => null),
  );

  if (!body.success) {
    throw new Error("Could not read your partners.", { cause: body.error });
  }

  return {
    donors: body.data.donors ?? [],
    hasMore: body.data.hasMore ?? false,
    nextOffset: body.data.nextOffset,
  };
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
    staleTime: 30_000,
  });

  const query = useInfiniteQuery(options);

  const resetAfterRefusal = useCallback(
    () => client.resetQueries({ queryKey, exact: true }),
    [client, queryKey],
  );

  const refetchInBackground = () =>
    client.infiniteQuery({ ...options, staleTime: 0 });

  const kept = readKeptLoad(query);

  const [pausedKey, setPausedKey] = useState<typeof queryKey | null>(null);

  const interrupted =
    kept.data !== undefined &&
    (query.isPaused || (query.isFetching && pausedKey === queryKey));

  const pendingKey = interrupted ? queryKey : null;

  if (pausedKey !== pendingKey) {
    setPausedKey(pendingKey);
  }

  const data = useMemo(
    () => kept.data?.pages.flatMap((page) => page.donors) ?? [],
    [kept.data],
  );

  const { fetchNextPage, hasNextPage, isFetchingNextPage } = query;

  const loadMore = useCallback(
    async (fetchOptions?: FetchNextPageOptions) => {
      if (!hasNextPage || isFetchingNextPage) {
        return;
      }

      await fetchNextPage(fetchOptions);
    },
    [fetchNextPage, hasNextPage, isFetchingNextPage],
  );

  return {
    data,
    pageCount: kept.data?.pages.length ?? 0,
    hasMore: hasNextPage,
    isLoadingMore: isFetchingNextPage,
    loadMore,
    /**
     * Nothing has loaded and a load is running or waiting. Offline, a load
     * with nothing cached waits for the connection: pending and paused, not
     * TanStack's `isLoading`, yet it has not answered.
     */
    isLoading: query.isLoading || (query.isPending && query.isPaused),
    error: kept.loadError,
    refreshError:
      kept.refreshError ?? (interrupted ? query.failureReason : null),
    isRefreshPaused: interrupted,
    isLoadMoreError:
      query.isFetchNextPageError ||
      (interrupted &&
        client.getQueryState(queryKey)?.fetchMeta?.fetchMore?.direction ===
          "forward"),
    isFetching: query.isFetching,
    dataUpdatedAt: query.dataUpdatedAt,
    refetch: query.refetch,
    resetAfterRefusal,
    refetchInBackground,
  };
}
