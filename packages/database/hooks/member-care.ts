"use client";

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import * as React from "react";

import { ownApiFetch } from "@asym/database/own-api";

import { runDetached } from "../detached";
import { parseJsonResponse } from "../http/parse-json-response";
import { getAdminSurfaceQueryKey } from "../query-keys";

import { z } from "zod";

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

const historyCursorSchema = z.object({
  before: z.iso.datetime({ offset: true }),
  id: z.guid(),
});

const historyCursorsSchema = z.partialRecord(
  z.enum(["activities", "thread", "privateNotes", "goals", "requirements"]),
  historyCursorSchema.nullable(),
);

export type MemberCareDetailResponse = {
  openGoalCount: number;
  next: z.infer<typeof historyCursorsSchema>;
  personnel: MemberCarePersonnel | null;
  activities: MemberCareActivity[];
  privateNotes: MemberCarePrivateNote[];
  goals: MemberCareGoal[];
  requirements: MemberCareRequirement[];
};

type MutationResponse = {
  id: string;
};

const memberCarePrioritySchema = z.enum([
  "Healthy",
  "Needs Attention",
  "At Risk",
  "Crisis",
]);

const memberCareActivityTypeSchema = z.enum([
  "Video Call",
  "In-Person Visit",
  "Check-in",
  "Pastoral Note",
  "Care Plan Update",
  "Crisis Intervention",
  "Birthday",
  "Prayer Request",
]);

const memberCarePersonnelSchema: z.ZodType<MemberCarePersonnel> = z.looseObject(
  {
    id: z.string(),
    name: z.string(),
    nameMissing: z.boolean(),
    location: z.string(),
    timezone: z.string(),
    status: memberCarePrioritySchema,
    lastCheckIn: z.string().nullable(),
    initials: z.string(),
    avatarUrl: z.string().optional(),
    role: z.string(),
    region: z.enum([
      "Africa",
      "SE Asia",
      "Europe",
      "Latin America",
      "Middle East",
      "North America",
    ]),
    healthSignals: z.looseObject({
      emotional: z.number().nullable(),
      spiritual: z.number().nullable(),
      physical: z.number().nullable(),
      financial: z.number().nullable(),
    }),
    careGaps: z.array(z.string()),
    manualAttention: z.boolean().optional(),
    birthDate: z.string().optional(),
  },
);

const memberCareActivitySchema: z.ZodType<MemberCareActivity> = z.looseObject({
  kind: z.enum(["thread", "activity"]),
  id: z.string(),
  personnelId: z.string(),
  type: memberCareActivityTypeSchema,
  content: z.string(),
  date: z.string(),
  authorId: z.string(),
  authorName: z.string(),
  isPrivate: z.literal(false),
});

const memberCarePrivateNoteSchema: z.ZodType<MemberCarePrivateNote> =
  z.looseObject({
    id: z.string(),
    personnelId: z.string(),
    content: z.string(),
    date: z.string(),
    authorId: z.string(),
    authorName: z.string(),
  });

const memberCareGoalSchema: z.ZodType<MemberCareGoal> = z.looseObject({
  id: z.string(),
  personnelId: z.string(),
  title: z.string(),
  status: z.enum(["pending", "active", "completed"]),
  targetDate: z.string().optional(),
});

const memberCareRequirementSchema: z.ZodType<MemberCareRequirement> =
  z.looseObject({
    id: z.string(),
    personnelId: z.string(),
    activityType: memberCareActivityTypeSchema,
    intervalDays: z.number(),
    notes: z.string().optional(),
  });

const memberCareDashboardResponseSchema: z.ZodType<MemberCareDashboardResponse> =
  z.looseObject({
    lastContacts: z.record(
      z.string(),
      z.partialRecord(memberCareActivityTypeSchema, z.string()),
    ),
    personnelTotal: z.number(),
    personnel: z.array(memberCarePersonnelSchema),
    activities: z.array(memberCareActivitySchema),
    goals: z.array(memberCareGoalSchema),
    requirements: z.array(memberCareRequirementSchema),
  });

const memberCareDetailResponseSchema: z.ZodType<MemberCareDetailResponse> =
  z.looseObject({
    openGoalCount: z.number().int().nonnegative(),
    next: historyCursorsSchema,
    personnel: memberCarePersonnelSchema.nullable(),
    activities: z.array(memberCareActivitySchema),
    privateNotes: z.array(memberCarePrivateNoteSchema),
    goals: z.array(memberCareGoalSchema),
    requirements: z.array(memberCareRequirementSchema),
  });

const mutationResponseSchema: z.ZodType<MutationResponse> = z.looseObject({
  id: z.string(),
});

type CareThreadPostInput = { personnelId: string; content: string };

type CareGoalInput = {
  id?: string;
  personnelId: string;
  title: string;
  status?: "pending" | "active" | "completed";
  targetDate?: string;
};

type CareActivityInput = {
  personnelId: string;
  type: string;
  content: string;
};

type CareRequirementInput = {
  id?: string;
  personnelId: string;
  activityType: string;
  intervalDays: number;
  notes?: string;
};

type ManualAttentionInput = { personnelId: string; manualAttention: boolean };

type MemberCareMutationInput =
  | CareActivityInput
  | CareGoalInput
  | CareRequirementInput
  | CareThreadPostInput
  | ManualAttentionInput;

async function invalidateMemberCareCaches(
  queryClient: QueryClient,
  personnelId: string,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: getAdminSurfaceQueryKey("memberCareDashboard"),
    }),
    queryClient.invalidateQueries({
      queryKey: [...getAdminSurfaceQueryKey("memberCareDetail"), personnelId],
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

  return await parseJsonResponse(response, memberCareDashboardResponseSchema);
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
      openGoalCount: 0,
      next: {},
      activities: [],
      privateNotes: [],
      goals: [],
      requirements: [],
    };
  }

  return await parseJsonResponse(response, memberCareDetailResponseSchema);
}

async function requestMutation(
  endpoint: string,
  method: "POST" | "PATCH",
  input: MemberCareMutationInput,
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

  return await parseJsonResponse(response, mutationResponseSchema);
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
    queryKey: [
      ...getAdminSurfaceQueryKey("memberCareDetail"),
      personnelId ?? "missing",
    ],
    queryFn: async () => {
      if (personnelId === undefined) {
        throw new Error("A member care detail read needs a personnel id.");
      }

      return await fetchMemberCareDetail(personnelId);
    },
  });
}

type HistoryItems = {
  activities: MemberCareActivity;
  thread: MemberCareActivity;
  privateNotes: MemberCarePrivateNote;
  goals: MemberCareGoal;
  requirements: MemberCareRequirement;
};

type HistorySchemas = { [K in keyof HistoryItems]: z.ZodType<HistoryItems[K]> };

const historyItems: HistorySchemas = {
  activities: memberCareActivitySchema,
  thread: memberCareActivitySchema,
  privateNotes: memberCarePrivateNoteSchema,
  goals: memberCareGoalSchema,
  requirements: memberCareRequirementSchema,
};

function useHistoryPages<K extends keyof HistoryItems>(
  personnelId: string,
  detail: UseQueryResult<MemberCareDetailResponse>,
  section: K,
) {
  const cursor = detail.data?.next[section];

  const query = useInfiniteQuery({
    queryKey: [
      ...getAdminSurfaceQueryKey("memberCareDetail"),
      personnelId,
      section,
      detail.dataUpdatedAt,
      cursor,
    ],
    enabled: false,
    gcTime: 0,
    initialPageParam: cursor,
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams({
        section,
        ...historyCursorSchema.parse(pageParam),
      });

      const response = await ownApiFetch(
        `/api/admin/member-care/directory/${personnelId}?${params}`,
        { signal },
      );

      return await parseJsonResponse(
        response,
        z.object({
          items: z.array(historyItems[section]),
          nextCursor: historyCursorSchema.nullable(),
        }),
      );
    },
    getNextPageParam: (page) => page.nextCursor,
  });

  const hasMore =
    query.data === undefined ? Boolean(cursor) : query.hasNextPage;

  return {
    items: query.data?.pages.flatMap((page) => page.items) ?? [],
    error: query.error,
    hasMore,
    loading: query.isFetching,
    loadMore() {
      if (hasMore && !query.isFetching) {
        runDetached(query.fetchNextPage({ cancelRefetch: false }));
      }
    },
  };
}

export function useMemberCareHistory(
  personnelId: string,
  detail: UseQueryResult<MemberCareDetailResponse>,
) {
  return {
    activities: useHistoryPages(personnelId, detail, "activities"),
    thread: useHistoryPages(personnelId, detail, "thread"),
    goals: useHistoryPages(personnelId, detail, "goals"),
    requirements: useHistoryPages(personnelId, detail, "requirements"),
    privateNotes: useHistoryPages(personnelId, detail, "privateNotes"),
  };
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
    mutationFn: (input: CareThreadPostInput) =>
      requestMutation("/api/admin/member-care/thread", "POST", input),
    onSuccess: (_result, variables) =>
      invalidateMemberCareCaches(queryClient, variables.personnelId),
  });
}

export function useCreateCarePrivateNote() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: CareThreadPostInput) =>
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
    mutationFn: (input: CareGoalInput) =>
      requestMutation("/api/admin/member-care/goals", "POST", input),
    onSuccess: (_result, variables) =>
      invalidateMemberCareCaches(queryClient, variables.personnelId),
  });
}

export function useLogCareActivity() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: CareActivityInput) =>
      requestMutation("/api/admin/member-care/activity", "POST", input),
    onSuccess: (_result, variables) =>
      invalidateMemberCareCaches(queryClient, variables.personnelId),
  });
}

export function useUpsertCareRequirement() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: CareRequirementInput) =>
      requestMutation("/api/admin/member-care/requirements", "POST", input),
    onSuccess: (_result, variables) =>
      invalidateMemberCareCaches(queryClient, variables.personnelId),
  });
}

export function useSetManualAttentionFlag() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: ManualAttentionInput) =>
      requestMutation("/api/admin/member-care/attention", "PATCH", input),
    onSuccess: (_result, variables) =>
      invalidateMemberCareCaches(queryClient, variables.personnelId),
  });
}

export function useLogActivity() {
  return useLogCareActivity();
}
