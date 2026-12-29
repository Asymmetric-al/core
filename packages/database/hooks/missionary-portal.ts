"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { parseJsonResponse } from "../http/parse-json-response";
import { useListLoadOptions } from "../load-failure";
import { getQueryClient } from "../providers/query-client";
import { jsonObjectSchema } from "../types/json";
import type { JsonObject } from "../types/json";

export type MissionaryPortalTask = {
  id: string;
  donor_id: string | null;
  title: string;
  description: string | null;
  task_type: string;
  status: string;
  priority: string;
  sort_key: number;
  due_date: string | null;
  completed_at: string | null;
  is_auto_generated: boolean;
  created_at: string | null;
  updated_at: string | null;
  donor: {
    id: string;
    name: string;
    email: string | null;
    avatar_url: string | null;
  } | null;
};

const supportBesideSchema = z.object({
  partnerCount: z.number(),
  monthly: z
    .array(z.object({ currency: z.string(), cents: z.number() }))
    .nullable(),
});

type SupportBeside = z.infer<typeof supportBesideSchema>;

export type MissionaryPortalSnapshot = {
  profile?: {
    id?: string;
    displayName?: string;
    email?: string | null;
    phone?: string | null;
    avatarUrl?: string | null;
  };
  publicPage?: {
    missionaryId: string;
    tagline: string | null;
    bio: string | null;
    missionField: string | null;
    location: string | null;
    coverUrl: string | null;
    socialLinks: JsonObject;
  } | null;
  support?: {
    goalCents?: number | null;
    goalCurrency?: string | null;
    raisedCents?: number | null;
    recurringMonthlyCents?: number | null;
    recurringCurrency?: string | null;
    /** Partners with an active recurring gift, anonymous ones included. */
    monthlyPartnerCount?: number | null;
    unnamedMonthlyPartnerCount?: number;
    pausedSupport?: SupportBeside;
    uncollectedSupport?: SupportBeside;
    percentFunded?: number | null;
    giftCount?: number;
    lastGiftAt?: string | null;
  } | null;
  donorRelationships?:
    | {
        id: string;
        displayName: string;
        email: string | null;
        phone: string | null;
        preferredContact: string | null;
        avatarUrl: string | null;
        location: string | null;
        status: string;
        totalGivenCents: number | null;
        lastGiftAt: string | null;
        lastGiftAmountCents: number | null;
        giftCount: number;
        frequency: string | null;
        tags: string[];
        hasActivePledge: boolean;
      }[]
    | null;
  recentGifts?:
    | {
        id: string;
        donorId: string | null;
        amountCents: number;
        currency: string | null;
        type: "Recurring" | "One-Time";
        date: string;
      }[]
    | null;
  giftHistoryComplete?: boolean;
  tasks?: MissionaryPortalTask[] | null;
  ministryUpdates?:
    | {
        id: string;
        title: string;
        excerpt: string;
        postType: string;
        imageUrl: string | null;
        visibility: string;
        status: string;
        reviewState?: string | null;
        workerWithheld?: boolean;
        createdAt: string | null;
        engagementCount: number;
      }[]
    | null;
  actions?: {
    editProfileUrl: string;
    createUpdateUrl: string;
    tasksUrl: string;
    donorsUrl: string;
  };
};

const missionaryPortalTaskSchema: z.ZodType<MissionaryPortalTask> =
  z.looseObject({
    id: z.string(),
    donor_id: z.string().nullable(),
    title: z.string(),
    description: z.string().nullable(),
    task_type: z.string(),
    status: z.string(),
    priority: z.string(),
    sort_key: z.number(),
    due_date: z.string().nullable(),
    completed_at: z.string().nullable(),
    is_auto_generated: z.boolean(),
    created_at: z.string().nullable(),
    updated_at: z.string().nullable(),
    donor: z
      .looseObject({
        id: z.string(),
        name: z.string(),
        email: z.string().nullable(),
        avatar_url: z.string().nullable(),
      })
      .nullable(),
  });

const missionaryPortalSnapshotSchema: z.ZodType<MissionaryPortalSnapshot> =
  z.looseObject({
    profile: z
      .looseObject({
        id: z.string().optional(),
        displayName: z.string().optional(),
        email: z.string().nullish(),
        phone: z.string().nullish(),
        avatarUrl: z.string().nullish(),
      })
      .optional(),
    publicPage: z
      .looseObject({
        missionaryId: z.string(),
        tagline: z.string().nullable(),
        bio: z.string().nullable(),
        missionField: z.string().nullable(),
        location: z.string().nullable(),
        coverUrl: z.string().nullable(),
        socialLinks: jsonObjectSchema,
      })
      .nullish(),
    support: z
      .looseObject({
        goalCents: z.number().nullish(),
        goalCurrency: z.string().nullish(),
        raisedCents: z.number().nullish(),
        recurringMonthlyCents: z.number().nullish(),
        recurringCurrency: z.string().nullish(),
        monthlyPartnerCount: z.number().nullish(),
        unnamedMonthlyPartnerCount: z.number().optional(),
        pausedSupport: supportBesideSchema.optional(),
        uncollectedSupport: supportBesideSchema.optional(),
        percentFunded: z.number().nullish(),
        giftCount: z.number().optional(),
        lastGiftAt: z.string().nullish(),
      })
      .nullish(),
    donorRelationships: z
      .array(
        z.looseObject({
          id: z.string(),
          displayName: z.string(),
          email: z.string().nullable(),
          phone: z.string().nullable(),
          preferredContact: z.string().nullable(),
          avatarUrl: z.string().nullable(),
          location: z.string().nullable(),
          status: z.string(),
          totalGivenCents: z.number().nullable(),
          lastGiftAt: z.string().nullable(),
          lastGiftAmountCents: z.number().nullable(),
          giftCount: z.number(),
          frequency: z.string().nullable(),
          tags: z.array(z.string()),
          hasActivePledge: z.boolean(),
        }),
      )
      .nullish(),
    recentGifts: z
      .array(
        z.looseObject({
          id: z.string(),
          donorId: z.string().nullable(),
          amountCents: z.number(),
          currency: z.string().nullable(),
          type: z.enum(["Recurring", "One-Time"]),
          date: z.string(),
        }),
      )
      .nullish(),
    giftHistoryComplete: z.boolean().optional(),
    tasks: z.array(missionaryPortalTaskSchema).nullish(),
    ministryUpdates: z
      .array(
        z.looseObject({
          id: z.string(),
          title: z.string(),
          excerpt: z.string(),
          postType: z.string(),
          imageUrl: z.string().nullable(),
          visibility: z.string(),
          status: z.string(),
          reviewState: z.string().nullish(),
          workerWithheld: z.boolean().optional(),
          createdAt: z.string().nullable(),
          engagementCount: z.number(),
        }),
      )
      .nullish(),
    actions: z
      .looseObject({
        editProfileUrl: z.string(),
        createUpdateUrl: z.string(),
        tasksUrl: z.string(),
        donorsUrl: z.string(),
      })
      .optional(),
  });

const missionaryPortalResponseSchema = z.looseObject({
  portal: missionaryPortalSnapshotSchema,
});

const pendingFollowRequestsResponseSchema = z.looseObject({
  requests: z.array(z.unknown()).optional(),
});

const MISSIONARY_PORTAL_QUERY_KEY = ["missionary", "portal"] as const;

export async function fetchMissionaryPortalSnapshot(): Promise<MissionaryPortalSnapshot> {
  const response = await ownApiFetch("/api/missionary/portal", {
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      "x-asym-omit-task-cards": "1",
    },
    method: "GET",
  });

  const payload = await parseJsonResponse(
    response,
    missionaryPortalResponseSchema,
  );

  return payload.portal;
}

const AUTOMATIC_RETRIES = 3;

function lacksShownPart(snapshot: MissionaryPortalSnapshot) {
  return (
    snapshot.support?.monthlyPartnerCount === null ||
    snapshot.recentGifts === null ||
    snapshot.ministryUpdates === null
  );
}

function useWithheldOnFailure<
  TData,
  TQuery extends {
    data: TData | undefined;
    error: Error | null;
    fetchStatus: "fetching" | "paused" | "idle";
    isFetching: boolean;
    isSuccess: boolean;
  },
>(query: TQuery) {
  const isRefreshPaused =
    query.data !== undefined && query.fetchStatus === "paused";

  const failedOrPaused = query.error !== null || isRefreshPaused;
  const [withheld, setWithheld] = useState(false);

  if (!withheld && failedOrPaused) {
    setWithheld(true);
  } else if (
    withheld &&
    !failedOrPaused &&
    !query.isFetching &&
    query.isSuccess
  ) {
    setWithheld(false);
  }

  const isWithheld = failedOrPaused || withheld;

  return {
    ...query,
    data: isWithheld ? undefined : query.data,
    isRefreshPaused,
    isWithheld,
  };
}

export function useMissionaryPortalSnapshot() {
  const query = useQuery({
    queryKey: MISSIONARY_PORTAL_QUERY_KEY,
    queryFn: fetchMissionaryPortalSnapshot,
    ...useListLoadOptions(MISSIONARY_PORTAL_QUERY_KEY),
    refetchInterval: ({ state }) =>
      state.status === "success" &&
      state.data &&
      lacksShownPart(state.data) &&
      state.dataUpdateCount <= AUTOMATIC_RETRIES
        ? 1000 * 2 ** (state.dataUpdateCount - 1)
        : false,
  });

  return useWithheldOnFailure(query);
}

/** Shared with the Updates page so a resolved request updates the count. */
export const PENDING_FOLLOW_REQUESTS_QUERY_KEY = [
  "missionary",
  "follower-requests",
  "pending",
] as const;

/** How many people are waiting for approval to follow the missionary. */
export function usePendingFollowRequestCount({
  enabled = true,
}: { enabled?: boolean } = {}) {
  const query = useQuery({
    ...useListLoadOptions(PENDING_FOLLOW_REQUESTS_QUERY_KEY),
    enabled,
    queryKey: PENDING_FOLLOW_REQUESTS_QUERY_KEY,
    queryFn: async () => {
      const response = await ownApiFetch(
        "/api/follower-requests?status=pending",
        {
          credentials: "same-origin",
          headers: { Accept: "application/json" },
          method: "GET",
        },
      );

      const payload = await parseJsonResponse(
        response,
        pendingFollowRequestsResponseSchema,
      );

      return payload.requests?.length ?? 0;
    },
  });

  return useWithheldOnFailure(query);
}

/** Call after accepting or declining a request so every count updates. */
export function refreshPendingFollowRequestCount() {
  return getQueryClient().invalidateQueries({
    queryKey: PENDING_FOLLOW_REQUESTS_QUERY_KEY,
  });
}
