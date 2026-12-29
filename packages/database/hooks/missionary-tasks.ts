"use client";

import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";

import { ownApiFetch } from "@asym/database/own-api";

import { runDetached } from "../detached";
import { parseJsonResponse } from "../http/parse-json-response";
import {
  isTransientLoadFailure,
  readRefusalKind,
  useInterruptedRefresh,
  useListLoadOptions,
  withdrawFailedRead,
} from "../load-failure";
import {
  appendTasks,
  BOARD_STATUSES,
  markLoadingMore,
  viewOfFullList,
} from "../missionary-task-views";
import {
  TaskBoardResponseSchema,
  TaskCountsSchema,
  TaskListResponseSchema,
  TaskPageResponseSchema,
} from "../missionary-tasks";

import type {
  LoadedLane,
  LoadedTaskView,
  TaskDay,
  TaskLane,
  TaskViewRequest,
} from "../missionary-task-views";
import type { Task, TaskCounts } from "../missionary-tasks";
import type { QueryClient } from "@tanstack/react-query";
import type { z } from "zod";

const TASKS_KEY = ["missionary", "tasks"] as const;
const VIEWS_KEY = [...TASKS_KEY, "view"] as const;
const COUNTS_KEY = [...TASKS_KEY, "counts"] as const;
const LIST_PAGE = 50;
const COLUMN_PAGE = 25;
const LARGEST_PAGE = 100;

const taskPageOrFullListSchema = TaskPageResponseSchema.or(
  TaskListResponseSchema,
);

const taskBoardOrFullListSchema = TaskBoardResponseSchema.or(
  TaskListResponseSchema,
);

let latestRead = 0;

function viewKey(request: TaskViewRequest | null) {
  return [...VIEWS_KEY, request] as const;
}

async function readTasks<T>(
  schema: z.ZodType<T>,
  request: TaskViewRequest,
  page: { status?: string; cursor?: string; limit: number },
  signal?: AbortSignal,
): Promise<T> {
  const params = new URLSearchParams({
    view: page.status ? "all" : request.view,
    limit: String(page.limit),
  });

  const optional = {
    status: page.status,
    type: request.type,
    priority: request.priority,
    donorId: request.donorId,
    search: request.search,
    dayStart: request.day?.start,
    dayEnd: request.day?.end,
    cursor: page.cursor,
  };

  for (const [name, value] of Object.entries(optional)) {
    if (value) {
      params.set(name, value);
    }
  }

  const response = await ownApiFetch(`/api/missionary/tasks?${params}`, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
    method: "GET",
    signal,
  });

  return await parseJsonResponse(response, schema);
}

function readLanePage(
  request: TaskViewRequest,
  lane: TaskLane,
  cursor: string,
  limit: number,
  signal?: AbortSignal,
) {
  return readTasks(
    TaskPageResponseSchema,
    request,
    { status: lane === "list" ? undefined : lane, cursor, limit },
    signal,
  );
}

function laneOf(page: {
  tasks: Task[];
  next: string | null;
  total?: number;
}): LoadedLane {
  return {
    tasks: page.tasks,
    next: page.next,
    total: page.total ?? null,
    more: "idle",
  };
}

async function readFirstPages(
  request: TaskViewRequest,
  read: number,
  shown: number,
  signal: AbortSignal,
): Promise<LoadedTaskView> {
  if (request.view === "board") {
    const board = await readTasks(
      taskBoardOrFullListSchema,
      request,
      { limit: COLUMN_PAGE },
      signal,
    );

    if ("tasks" in board) {
      return viewOfFullList(request, read, board.tasks);
    }

    const lanes: LoadedTaskView["lanes"] = {};

    for (const status of BOARD_STATUSES) {
      lanes[status] = laneOf(board.columns[status]);
    }

    return { request, read, lanes, deferred: board.deferred };
  }

  const page = await readTasks(
    taskPageOrFullListSchema,
    request,
    {
      limit:
        request.limit ?? Math.min(Math.max(shown, LIST_PAGE), LARGEST_PAGE),
    },
    signal,
  );

  return "next" in page
    ? { request, read, lanes: { list: laneOf(page) }, deferred: 0 }
    : viewOfFullList(request, read, page.tasks);
}

async function readTaskView(
  client: QueryClient,
  request: TaskViewRequest,
  signal: AbortSignal,
): Promise<LoadedTaskView> {
  latestRead += 1;
  const read = latestRead;

  const current = (lane: TaskLane) =>
    client.getQueryData<LoadedTaskView>(viewKey(request))?.lanes[lane];

  const shown = (lane: TaskLane) => current(lane)?.tasks.length ?? 0;

  let view = await readFirstPages(request, read, shown("list"), signal);

  if (request.limit !== undefined && !current("list")?.hasLoadedMore) {
    return view;
  }

  await Promise.all(
    [...BOARD_STATUSES, "list" as const].map(async (lane) => {
      for (;;) {
        const held = view.lanes[lane];
        const missing = shown(lane) - (held?.tasks.length ?? 0);

        if (!held?.next || missing <= 0) {
          return;
        }

        const page = await readLanePage(
          request,
          lane,
          held.next,
          Math.min(Math.max(missing, COLUMN_PAGE), LARGEST_PAGE),
          signal,
        );

        view = appendTasks(view, lane, held.next, page);
      }
    }),
  );

  return view;
}

function narrowsSameView(held: TaskViewRequest, request: TaskViewRequest) {
  return held.view === request.view && held.donorId === request.donorId;
}

export function useMissionaryTaskView(request: TaskViewRequest | null) {
  const queryClient = useQueryClient();
  const [shown, setShown] = useState<TaskViewRequest>();

  const previous =
    shown && request && shown !== request && narrowsSameView(shown, request)
      ? shown
      : undefined;

  const subscribe = useCallback(
    (notify: () => void) =>
      previous
        ? queryClient.getQueryCache().subscribe(notify)
        : () => undefined,
    [previous, queryClient],
  );

  const placeholderData = useSyncExternalStore(
    subscribe,
    () => {
      const state = previous
        ? queryClient.getQueryState<LoadedTaskView>(viewKey(previous))
        : undefined;

      return !state ||
        state.error ||
        state.fetchStatus === "paused" ||
        state.data?.refreshError
        ? undefined
        : state.data;
    },
    () => undefined,
  );

  const query = useQuery({
    ...useListLoadOptions(VIEWS_KEY),
    queryKey: viewKey(request),
    queryFn: request
      ? ({ client, signal }) => readTaskView(client, request, signal)
      : skipToken,
    placeholderData,
    networkMode: "always",
    retry: false,
    staleTime: 0,
  });

  if (!query.isPlaceholderData && query.data && query.data.request !== shown) {
    setShown(query.data.request);
  }

  return query;
}

export function useMissionaryTaskCounts({
  day,
  donorId,
  enabled = true,
}: {
  day: TaskDay | null;
  donorId?: string;
  enabled?: boolean;
}) {
  const queryKey = [...COUNTS_KEY, { day, donorId }] as const;
  const interrupted = useInterruptedRefresh(queryKey);

  return useQuery({
    ...useListLoadOptions(COUNTS_KEY, 1),
    queryKey,
    select: (counts: TaskCounts) => (interrupted ? undefined : counts),
    enabled,
    queryFn: day
      ? async ({ signal }) => {
          const params = new URLSearchParams({
            dayStart: day.start,
            dayEnd: day.end,
          });

          if (donorId) {
            params.set("donorId", donorId);
          }

          const response = await ownApiFetch(
            `/api/missionary/tasks/counts?${params}`,
            {
              credentials: "same-origin",
              headers: { Accept: "application/json" },
              method: "GET",
              signal,
            },
          );

          return await parseJsonResponse(response, TaskCountsSchema);
        }
      : skipToken,
    networkMode: "always",
    staleTime: 0,
  });
}

function taskCache(client: QueryClient) {
  const change = (
    request: TaskViewRequest,
    update: (view: LoadedTaskView) => LoadedTaskView,
  ) => {
    const key = viewKey(request);
    const current = client.getQueryState<LoadedTaskView>(key);

    if (!current?.data) {
      return;
    }

    const next = update(current.data);

    client.setQueryData<LoadedTaskView>(
      key,
      current.error && isTransientLoadFailure(current.error)
        ? { ...next, refreshError: current.error }
        : next,
    );
  };

  const cancelReads = () => client.cancelQueries({ queryKey: TASKS_KEY });

  return {
    cancelReads,
    newestRead: () => latestRead,
    async readAgain(mode: "join" | "replace" = "replace") {
      if (mode === "replace") {
        await cancelReads();
      }

      client.removeQueries({ queryKey: VIEWS_KEY, type: "inactive" });
      const options = { cancelRefetch: false };
      const views = client.invalidateQueries({ queryKey: VIEWS_KEY }, options);
      runDetached(client.invalidateQueries({ queryKey: COUNTS_KEY }, options));
      await views;
    },
    view: (request: TaskViewRequest) =>
      client.getQueryData<LoadedTaskView>(viewKey(request)),
    change,
    changeShown(update: (view: LoadedTaskView) => LoadedTaskView) {
      const shown = client.getQueriesData<LoadedTaskView>({
        queryKey: VIEWS_KEY,
        type: "active",
      });

      for (const [, view] of shown) {
        if (view) {
          change(view.request, update);
        }
      }
    },
    async loadMore(request: TaskViewRequest, lane: TaskLane) {
      const shown = client.getQueryData<LoadedTaskView>(viewKey(request));
      const held = shown?.lanes[lane];

      if (!shown || !held?.next || held.more === "loading") {
        return;
      }

      const cursor = held.next;

      const isStillShown = () =>
        client.getQueryData<LoadedTaskView>(viewKey(request))?.read ===
        shown.read;

      change(request, (view) => markLoadingMore(view, lane, "loading"));

      try {
        const page = await readLanePage(
          request,
          lane,
          cursor,
          lane === "list" ? LIST_PAGE : COLUMN_PAGE,
        );

        if (isStillShown()) {
          change(request, (view) => appendTasks(view, lane, cursor, page));
        }
      } catch (error) {
        if (!isStillShown()) {
          return;
        }

        const cache = client.getQueryCache();

        const query = cache.find<unknown, unknown>({
          queryKey: viewKey(request),
        });

        if (!query) {
          return;
        }

        const active = query.isActive();

        const transient =
          error instanceof Error && isTransientLoadFailure(error);

        if (!active && !transient) {
          cache.remove(query);

          return;
        }

        if (error instanceof Error && readRefusalKind(error) !== null) {
          withdrawFailedRead(cache, query, error, Date.now());
        } else {
          change(request, (view) => markLoadingMore(view, lane, "failed"));
        }

        if (active) {
          throw error;
        }
      }
    },
  };
}

export type MissionaryTaskCache = ReturnType<typeof taskCache>;

export function useMissionaryTaskCache(): MissionaryTaskCache {
  const client = useQueryClient();

  return useMemo(() => taskCache(client), [client]);
}
