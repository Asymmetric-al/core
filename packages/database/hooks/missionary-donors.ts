"use client";

import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";

import { ownApiFetch } from "@asym/database/own-api";

import { answeredCode } from "../worker-record-state";

/**
 * Missionary "Partners" donor rows.
 *
 * This hook fetches the server-redacted endpoint
 * `GET /api/missionary/donors` (`@asym/api/missionary-portal/donors`). It must
 * not read the raw `donors` table client-side: anonymous donor identity is
 * stripped server-side before data reaches the browser.
 */

export type ActivityType =
  | "gift"
  | "note"
  | "call"
  | "email"
  | "meeting"
  | "pledge_started"
  | "pledge_completed";

export type GiftType =
  "Online" | "Check" | "Cash" | "Bank Transfer" | "Stock" | "In-Kind";

export type RecurringStatus = "active" | "completed" | "paused" | "cancelled";

export interface MissionaryDonorActivity {
  id: string;
  type: ActivityType | string;
  date: string;
  title: string;
  description?: string;
  amount?: number | null;
  currency: string | null;
  status?: string;
  gift_type?: GiftType | string;
  note?: string;
}

export interface MissionaryRecurringDonation {
  id: string;
  amount: number;
  currency: string | null;
  frequency: string;
  status: RecurringStatus | string;
  start_date: string;
  end_date?: string;
  next_payment_date?: string;
  total_paid: number;
  total_expected: number;
  payments_completed: number;
  payments_remaining: number;
  payment_method?: string;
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
  type: "Individual" | "Organization" | "Church";
  status: "Active" | "Lapsed" | "New" | "At Risk";
  total_given: number | null;
  last_gift_date: string | null;
  last_gift_amount: number | null;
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

const MISSIONARY_DONOR_PAGE_SIZE = 50;

async function fetchMissionaryDonorRowsPage(
  offset: number,
  transport = ownApiFetch,
): Promise<MissionaryDonorRowsPage> {
  const searchParams = new URLSearchParams({
    limit: String(MISSIONARY_DONOR_PAGE_SIZE),
    offset: String(offset),
  });

  const response = await transport(`/api/missionary/donors?${searchParams}`, {
    headers: { accept: "application/json" },
  });

  if (!response.ok) {
    let message = `Failed to load donors (${response.status})`;
    let code: string | undefined;
    try {
      const body = (await response.json()) as { error?: unknown };
      if (body?.error) {
        message = String(body.error);
      }
      code = answeredCode(body);
    } catch {
      // Keep the status-based message.
    }
    throw Object.assign(new Error(message), { status: response.status, code });
  }

  const body = (await response.json()) as Partial<MissionaryDonorRowsPage>;
  return {
    donors: body.donors ?? [],
    hasMore: body.hasMore ?? false,
    nextOffset:
      typeof body.nextOffset === "number" && Number.isFinite(body.nextOffset)
        ? body.nextOffset
        : null,
  };
}

export function useMissionaryDonorRows(
  missionaryId: string | null | undefined,
) {
  const client = useQueryClient();
  const options = infiniteQueryOptions({
    queryKey: ["donors", "missionary", missionaryId ?? null, "redacted"],
    queryFn: ({ pageParam }) => fetchMissionaryDonorRowsPage(pageParam),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.nextOffset ?? undefined,
    enabled: Boolean(missionaryId),
    staleTime: 30_000,
  });

  const query = useInfiniteQuery(options);
  const refetchInBackground = (transport: typeof ownApiFetch) =>
    client.fetchInfiniteQuery({
      ...options,
      staleTime: 0,
      queryFn: ({ pageParam }) =>
        fetchMissionaryDonorRowsPage(pageParam, transport),
    });

  const data = query.data?.pages.flatMap((page) => page.donors) ?? [];

  async function loadMore() {
    if (!query.hasNextPage || query.isFetchingNextPage) {
      return;
    }
    await query.fetchNextPage();
  }

  return {
    data,
    hasMore: query.hasNextPage,
    isLoadingMore: query.isFetchingNextPage,
    loadMore,
    /**
     * Nothing has loaded and a load is running or waiting. Offline, a load
     * with nothing cached waits for the connection: pending and paused, not
     * TanStack's `isLoading`, yet it has not answered.
     */
    isLoading: query.isLoading || (query.isPending && query.isPaused),
    error: (query.error as Error | null) ?? null,
    dataUpdatedAt: query.dataUpdatedAt,
    refetch: query.refetch,
    refetchInBackground,
  };
}
