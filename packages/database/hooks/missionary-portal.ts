"use client";

import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { parseJsonResponse } from "../http/parse-json-response";
import { getQueryClient } from "../providers/query-client";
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
  created_at: string;
  updated_at: string;
  donor: {
    id: string;
    name: string;
    email: string | null;
    avatar_url: string | null;
  } | null;
};

export type MissionaryPortalSnapshot = {
  profile: {
    id: string;
    displayName: string;
    email: string | null;
    phone: string | null;
    avatarUrl: string | null;
  };
  publicPage: {
    missionaryId: string;
    tagline: string | null;
    bio: string | null;
    missionField: string | null;
    location: string | null;
    coverUrl: string | null;
    socialLinks: JsonObject;
  };
  support: {
    goalCents: number | null;
    goalCurrency: string | null;
    raisedCents: number | null;
    recurringMonthlyCents: number | null;
    recurringCurrency: string | null;
    /** Partners with an active recurring gift, anonymous ones included. */
    monthlyPartnerCount: number;
    percentFunded: number | null;
    activeDonorCount: number;
    giftCount: number;
    lastGiftAt: string | null;
  };
  donorRelationships: {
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
  }[];
  recentGifts: {
    id: string;
    donorId: string | null;
    amountCents: number;
    currency: string | null;
    type: "Recurring" | "One-Time";
    date: string;
  }[];
  tasks: MissionaryPortalTask[];
  ministryUpdates: {
    id: string;
    title: string;
    excerpt: string;
    postType: string;
    imageUrl: string | null;
    visibility: string;
    status: string;
    createdAt: string | null;
    engagementCount: number;
  }[];
  actions: {
    editProfileUrl: string;
    createUpdateUrl: string;
    tasksUrl: string;
    donorsUrl: string;
  };
};

const pendingFollowRequestsResponseSchema = z.looseObject({
  requests: z.array(z.unknown()).optional(),
});

const MISSIONARY_PORTAL_QUERY_KEY = ["missionary", "portal"] as const;

export async function fetchMissionaryPortalSnapshot(): Promise<MissionaryPortalSnapshot> {
  const response = await ownApiFetch("/api/missionary/portal", {
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
    },
    method: "GET",
  });

  const payload = await parseJsonResponse<{ portal: MissionaryPortalSnapshot }>(
    response,
  );

  return payload.portal;
}

export function useMissionaryPortalSnapshot() {
  return useQuery({
    queryKey: MISSIONARY_PORTAL_QUERY_KEY,
    queryFn: fetchMissionaryPortalSnapshot,
  });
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
  return useQuery({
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
}

/** Call after accepting or declining a request so every count updates. */
export function refreshPendingFollowRequestCount() {
  return getQueryClient().invalidateQueries({
    queryKey: PENDING_FOLLOW_REQUESTS_QUERY_KEY,
  });
}
