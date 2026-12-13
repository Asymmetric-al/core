"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import { ownApiFetch } from "@asym/database/own-api";

import { parseJsonResponse } from "../http/parse-json-response";
import { getAdminSurfaceQueryKey } from "../query-keys";

import type { QueryClient, UseQueryResult } from "@tanstack/react-query";

export type MemberCarePriority =
  | "Healthy"
  | "Needs Attention"
  | "At Risk"
  | "Crisis";

export type MemberCareActivityType =
  | "Video Call"
  | "In-Person Visit"
  | "Check-in"
  | "Pastoral Note"
  | "Care Plan Update"
  | "Crisis Intervention"
  | "Birthday"
  | "Prayer Request";

export type MemberCarePersonnel = {
  id: string;
  name: string;
  nameMissing: boolean;
  location: string;
  timezone: string;
  status: MemberCarePriority;
  lastCheckIn: string | null;
  initials: string;
  avatarUrl?: string;
  role: string;
  region:
    | "Africa"
    | "SE Asia"
    | "Europe"
    | "Latin America"
    | "Middle East"
    | "North America";
  healthSignals: {
    emotional: number | null;
    spiritual: number | null;
    physical: number | null;
    financial: number | null;
  };
  careGaps: string[];
  manualAttention?: boolean;
  birthDate?: string;
};

export type MemberCareActivity = {
  kind: "thread" | "activity";
  id: string;
  personnelId: string;
  type: MemberCareActivityType;
  content: string;
  date: string;
  authorId: string;
  authorName: string;
  isPrivate: false;
};

export type MemberCarePrivateNote = {
  id: string;
  personnelId: string;
  content: string;
  date: string;
  authorId: string;
  authorName: string;
};

export type MemberCareGoal = {
  id: string;
  personnelId: string;
  title: string;
  status: "pending" | "active" | "completed";
  targetDate?: string;
};

export type MemberCareRequirement = {
  id: string;
  personnelId: string;
  activityType: MemberCareActivityType;
  intervalDays: number;
  notes?: string;
};

export type MemberCareDashboardResponse = {
  lastContacts: MemberCareLastContacts;
  personnelTotal: number;
  personnel: MemberCarePersonnel[];
  activities: MemberCareActivity[];
  goals: MemberCareGoal[];
  requirements: MemberCareRequirement[];
};

export type MemberCareLastContacts = Record<
  string,
  Partial<Record<MemberCareActivityType, string>>
>;

export type MemberCareDetailResponse = {
  personnel: MemberCarePersonnel | null;
  activities: MemberCareActivity[];
  privateNotes: MemberCarePrivateNote[];
  goals: MemberCareGoal[];
  requirements: MemberCareRequirement[];
};

type MutationResponse = {
  id: string;
};

async function invalidateMemberCareCaches(
  queryClient: QueryClient,
  personnelId: string,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: getAdminSurfaceQueryKey("memberCareDashboard"),
    }),
    queryClient.invalidateQueries({
      queryKey: getAdminSurfaceQueryKey("memberCareDetail").concat(personnelId),
    }),
  ]);
}

async function fetchMemberCareDashboard(): Promise<MemberCareDashboardResponse> {
  const response = await ownApiFetch("/api/admin/member-care/dashboard", {
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
    },
    method: "GET",
  });

  return await parseJsonResponse<MemberCareDashboardResponse>(response);
}

async function fetchMemberCareDetail(
  personnelId: string,
): Promise<MemberCareDetailResponse> {
  const response = await ownApiFetch(
    `/api/admin/member-care/directory/${personnelId}`,
    {
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
      },
      method: "GET",
    },
  );

  if (response.status === 404) {
    return {
      personnel: null,
      activities: [],
      privateNotes: [],
      goals: [],
      requirements: [],
    };
  }

  return await parseJsonResponse<MemberCareDetailResponse>(response);
}

async function requestMutation<TInput>(
  endpoint: string,
  method: "POST" | "PATCH",
  input: TInput,
): Promise<MutationResponse> {
  const response = await ownApiFetch(endpoint, {
    body: JSON.stringify(input),
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    method,
  });

  return await parseJsonResponse<MutationResponse>(response);
}

export function useMemberCareDashboardQuery(options?: { enabled?: boolean }) {
  return useQuery({
    enabled: options?.enabled ?? true,
    queryKey: getAdminSurfaceQueryKey("memberCareDashboard"),
    queryFn: fetchMemberCareDashboard,
  });
}

export function useCareDashboard(options?: { enabled?: boolean }) {
  return useMemberCareDashboardQuery(options);
}

export function useMemberCareDetailQuery(
  personnelId: string | undefined,
  options?: { enabled?: boolean },
) {
  return useQuery({
    enabled: Boolean(personnelId) && (options?.enabled ?? true),
    queryKey: getAdminSurfaceQueryKey("memberCareDetail").concat(
      personnelId ?? "missing",
    ),
    queryFn: () => fetchMemberCareDetail(personnelId as string),
  });
}

type CareQuery<T> = UseQueryResult<T>;

type CareField = keyof CareQuery<unknown>;

type CareView<Q extends CareQuery<unknown>, D> = {
  readonly [K in CareField]: K extends "data" ? D : Q[K];
};

type DirectoryExtras = {
  readonly personnelTotal: number;
  readonly activities: MemberCareActivity[];
  readonly requirements: MemberCareRequirement[];
  readonly lastContacts: MemberCareLastContacts | undefined;
};

function careView<Q extends CareQuery<unknown>, D>(
  query: Q,
  data: () => D,
): CareView<Q, D> {
  return {
    get status() {
      return query.status;
    },
    get fetchStatus() {
      return query.fetchStatus;
    },
    get isPending() {
      return query.isPending;
    },
    get isSuccess() {
      return query.isSuccess;
    },
    get isError() {
      return query.isError;
    },
    get isInitialLoading() {
      return query.isLoading;
    },
    get isLoading() {
      return query.isLoading;
    },
    get data() {
      return data();
    },
    get dataUpdatedAt() {
      return query.dataUpdatedAt;
    },
    get error() {
      return query.error;
    },
    get errorUpdatedAt() {
      return query.errorUpdatedAt;
    },
    get failureCount() {
      return query.failureCount;
    },
    get failureReason() {
      return query.failureReason;
    },
    get errorUpdateCount() {
      return query.errorUpdateCount;
    },
    get isFetched() {
      return query.isFetched;
    },
    get isFetchedAfterMount() {
      return query.isFetchedAfterMount;
    },
    get isFetching() {
      return query.isFetching;
    },
    get isRefetching() {
      return query.isRefetching;
    },
    get isLoadingError() {
      return query.isLoadingError;
    },
    get isPaused() {
      return query.isPaused;
    },
    get isPlaceholderData() {
      return query.isPlaceholderData;
    },
    get isRefetchError() {
      return query.isRefetchError;
    },
    get isStale() {
      return query.isStale;
    },
    get refetch() {
      return query.refetch;
    },
    get isEnabled() {
      return query.isEnabled;
    },
  };
}

function careResult<T, D>(query: CareQuery<T>, data: () => D) {
  if (query.status === "pending") {
    return careView(query, data);
  }

  if (query.status === "success") {
    return careView(query, data);
  }

  if (query.isLoadingError) {
    return careView(query, data);
  }

  return careView(query, data);
}

function directoryView<Q extends CareQuery<MemberCareDashboardResponse>>(
  query: Q,
): CareView<Q, MemberCarePersonnel[]> & DirectoryExtras {
  return {
    get status() {
      return query.status;
    },
    get fetchStatus() {
      return query.fetchStatus;
    },
    get isPending() {
      return query.isPending;
    },
    get isSuccess() {
      return query.isSuccess;
    },
    get isError() {
      return query.isError;
    },
    get isInitialLoading() {
      return query.isLoading;
    },
    get isLoading() {
      return query.isLoading;
    },
    get data() {
      return query.data?.personnel ?? [];
    },
    get dataUpdatedAt() {
      return query.dataUpdatedAt;
    },
    get error() {
      return query.error;
    },
    get errorUpdatedAt() {
      return query.errorUpdatedAt;
    },
    get failureCount() {
      return query.failureCount;
    },
    get failureReason() {
      return query.failureReason;
    },
    get errorUpdateCount() {
      return query.errorUpdateCount;
    },
    get isFetched() {
      return query.isFetched;
    },
    get isFetchedAfterMount() {
      return query.isFetchedAfterMount;
    },
    get isFetching() {
      return query.isFetching;
    },
    get isRefetching() {
      return query.isRefetching;
    },
    get isLoadingError() {
      return query.isLoadingError;
    },
    get isPaused() {
      return query.isPaused;
    },
    get isPlaceholderData() {
      return query.isPlaceholderData;
    },
    get isRefetchError() {
      return query.isRefetchError;
    },
    get isStale() {
      return query.isStale;
    },
    get refetch() {
      return query.refetch;
    },
    get isEnabled() {
      return query.isEnabled;
    },
    get personnelTotal() {
      return query.data?.personnelTotal ?? 0;
    },
    get activities() {
      return query.data?.activities ?? [];
    },
    get requirements() {
      return query.data?.requirements ?? [];
    },
    get lastContacts() {
      return query.data?.lastContacts;
    },
  };
}

function directoryResult(query: CareQuery<MemberCareDashboardResponse>) {
  if (query.status === "pending") {
    return directoryView(query);
  }

  if (query.status === "success") {
    return directoryView(query);
  }

  if (query.isLoadingError) {
    return directoryView(query);
  }

  return directoryView(query);
}

function activitiesFor(personnelId: string | undefined) {
  const none: MemberCareActivity[] = [];
  const filtered = new WeakMap<MemberCareActivity[], MemberCareActivity[]>();

  return (activities: MemberCareActivity[] | undefined) => {
    if (!activities) {
      return none;
    }

    if (!personnelId) {
      return activities;
    }

    const known = filtered.get(activities);

    if (known) {
      return known;
    }

    const own = activities.filter((entry) => entry.personnelId === personnelId);
    filtered.set(activities, own);

    return own;
  };
}

export function useCarePersonnel(options?: { enabled?: boolean }) {
  return directoryResult(useMemberCareDashboardQuery(options));
}

export function useCareActivity(personnelId?: string) {
  const query = useMemberCareDashboardQuery();
  const pick = React.useMemo(() => activitiesFor(personnelId), [personnelId]);

  return careResult(query, () => pick(query.data?.activities));
}

export function useCareProfile(id: string) {
  const query = useMemberCareDetailQuery(id);

  return careResult(query, () => query.data?.personnel ?? null);
}

export function useCarePrivateNotes(personnelId: string) {
  const query = useMemberCareDetailQuery(personnelId);

  return careResult(query, () => query.data?.privateNotes ?? []);
}

export function useCreateCareThreadPost() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { personnelId: string; content: string }) =>
      requestMutation("/api/admin/member-care/thread", "POST", input),
    onSuccess: (_result, variables) =>
      invalidateMemberCareCaches(queryClient, variables.personnelId),
  });
}

export function useCreateCarePrivateNote() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { personnelId: string; content: string }) =>
      requestMutation("/api/admin/member-care/private-notes", "POST", input),
    onSuccess: (_result, variables) =>
      invalidateMemberCareCaches(queryClient, variables.personnelId),
  });
}

export function useCreatePrivateNote() {
  return useCreateCarePrivateNote();
}

export function useCreateOrUpdateCareGoal() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: {
      id?: string;
      personnelId: string;
      title: string;
      status?: "pending" | "active" | "completed";
      targetDate?: string;
    }) => requestMutation("/api/admin/member-care/goals", "POST", input),
    onSuccess: (_result, variables) =>
      invalidateMemberCareCaches(queryClient, variables.personnelId),
  });
}

export function useLogCareActivity() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: {
      personnelId: string;
      type: string;
      content: string;
    }) => requestMutation("/api/admin/member-care/activity", "POST", input),
    onSuccess: (_result, variables) =>
      invalidateMemberCareCaches(queryClient, variables.personnelId),
  });
}

export function useUpsertCareRequirement() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: {
      id?: string;
      personnelId: string;
      activityType: string;
      intervalDays: number;
      notes?: string;
    }) => requestMutation("/api/admin/member-care/requirements", "POST", input),
    onSuccess: (_result, variables) =>
      invalidateMemberCareCaches(queryClient, variables.personnelId),
  });
}

export function useSetManualAttentionFlag() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { personnelId: string; manualAttention: boolean }) =>
      requestMutation("/api/admin/member-care/attention", "PATCH", input),
    onSuccess: (_result, variables) =>
      invalidateMemberCareCaches(queryClient, variables.personnelId),
  });
}

export function useLogActivity() {
  return useLogCareActivity();
}
