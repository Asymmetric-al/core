"use client";

import {
  createCommandKeys,
  isFinalAnswer,
  UNKNOWN_ANSWER_MESSAGE,
} from "@asym/database/command-keys";
import {
  useMissionaryTaskCache,
  useMissionaryTaskCounts,
  useMissionaryTaskView,
} from "@asym/database/hooks";
import type { MissionaryTaskCache } from "@asym/database/hooks";
import {
  isBoardStatus,
  loadedTasks,
  markTaskVersion,
  moveCard,
  removeTask,
  settleTask,
} from "@asym/database/missionary-task-views";
import type {
  TaskDay,
  TaskLane,
  TaskPlace,
  TaskViewRequest,
} from "@asym/database/missionary-task-views";
import type { TaskCounts, TaskStatus } from "@asym/database/missionary-tasks";
import {
  answeredCode,
  isWorkerRecordNotSetUpError,
} from "@asym/database/worker-record-state";
import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";

import { useAskAgainWhile } from "./use-ask-again-while";
import { useAuth } from "./use-auth";
import { calendarStart, useCalendarNow } from "./use-calendar-now";
import { fetchJsonResult } from "../http/fetch-result";
import type { FetchFailure } from "../http/fetch-result";

export type {
  Task,
  TaskPriority,
  TaskStatus,
  TaskType,
} from "@asym/database/missionary-tasks";

export type { TaskLane } from "@asym/database/missionary-task-views";

export type TaskQuery = Omit<TaskViewRequest, "day" | "donorId">;

export type TaskCountsState = TaskCounts | "loading" | "unavailable";

const WHOLE_BOARD: TaskQuery = { view: "board" };
const DONOR_OPEN: TaskQuery = { view: "open" };
const DONOR_COMPLETED: TaskQuery = { view: "completed", limit: 5 };

function useTaskDay(): TaskDay | null {
  const today = useCalendarNow("day");

  return useMemo(() => {
    if (today === null) {
      return null;
    }

    const start = calendarStart(today);

    const end = new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate() + 1,
    );

    return { start: start.toISOString(), end: end.toISOString() };
  }, [today]);
}

function useCounts(
  day: TaskDay | null,
  donorId?: string,
  enabled = true,
): TaskCountsState {
  const { data, isError, isFetching } = useMissionaryTaskCounts({
    day,
    donorId,
    enabled,
  });

  if (isError) {
    return isFetching ? "loading" : "unavailable";
  }

  return data ?? "loading";
}

export function useTaskCounts({ enabled = true }: { enabled?: boolean } = {}) {
  return useCounts(useTaskDay(), undefined, enabled);
}

type TaskWrite =
  | { method: "PATCH"; change: { status: TaskStatus; place?: TaskPlace } }
  | { method: "DELETE"; change?: undefined };

const storedTaskAnswer = z.object({
  task: z.object({
    row_version: z.number(),
    completed_at: z.string().nullish(),
  }),
});

type StoredTask = z.infer<typeof storedTaskAnswer>["task"];

type TaskWriteResult =
  | { saved: true }
  | {
      saved: false;
      reason: "not_set_up" | "changed" | "failed";
      message: string;
    };

const commandKeys = createCommandKeys();

async function sendTaskWrite(
  taskId: string,
  { method, change }: TaskWrite,
  expectedVersion: number | undefined,
) {
  const body = JSON.stringify({ ...change, expectedVersion });
  const command = `${method} ${taskId} ${body}`;

  const result = await fetchJsonResult(
    `/api/missionary/tasks/${encodeURIComponent(taskId)}`,
    {
      method,
      body,
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "Idempotency-Key": commandKeys.keyFor(command),
      },
    },
  );

  if (
    result.ok ||
    (result.error.kind === "http" && isFinalAnswer(result.error.status))
  ) {
    commandKeys.answered(command);
  }

  return result;
}

function failureOf(error: FetchFailure): TaskWriteResult {
  if (isWorkerRecordNotSetUpError(error)) {
    return { saved: false, reason: "not_set_up", message: error.message };
  }

  if (error.kind !== "http") {
    return {
      saved: false,
      reason: "failed",
      message: UNKNOWN_ANSWER_MESSAGE,
    };
  }

  return {
    saved: false,
    reason:
      answeredCode(error.payload) === "task_changed" ? "changed" : "failed",
    message: error.message,
  };
}

function useTaskWrites(cache: MissionaryTaskCache, refuse: () => void) {
  const writes = useRef({ open: 0, readAfter: false });

  const lastVersion = useRef(new Map<string, Promise<number | undefined>>());

  return useCallback(
    async (
      taskId: string,
      write: TaskWrite,
      settle: (saved: boolean, stored?: StoredTask) => void,
    ): Promise<TaskWriteResult> => {
      writes.current.open += 1;
      const seen = cache.find(taskId)?.row_version;
      const before = lastVersion.current.get(taskId);

      const run = async () => {
        const version = before ? ((await before) ?? seen) : seen;
        const answer = await sendTaskWrite(taskId, write, version);

        const parsed = storedTaskAnswer.safeParse(
          answer.ok ? answer.data : undefined,
        );

        const stored = parsed.success ? parsed.data.task : undefined;

        const failure = answer.ok ? null : failureOf(answer.error);

        const seenNext =
          failure && !failure.saved && failure.reason === "changed"
            ? undefined
            : (stored?.row_version ?? version);

        return { answer, stored, failure, seenNext };
      };

      const running = run();
      const ownVersion = running.then(({ seenNext }) => seenNext);
      lastVersion.current.set(taskId, ownVersion);

      const { answer, stored, failure } = await running;

      writes.current.open -= 1;
      await cache.cancelReads();

      if (stored) {
        cache.changeEvery((view) =>
          markTaskVersion(view, taskId, stored.row_version),
        );
      }

      settle(answer.ok, stored);

      if (lastVersion.current.get(taskId) === ownVersion) {
        lastVersion.current.delete(taskId);
      }

      const refused =
        failure !== null && !failure.saved && failure.reason === "not_set_up";

      if (refused) {
        refuse();
      } else {
        writes.current.readAfter = true;
      }

      if (writes.current.open === 0 && !refused) {
        writes.current.readAfter = false;
        cache.readAgain().catch(() => undefined);
      }

      if (!answer.ok) {
        console.error("Task request error:", answer.error);
      }

      return failure ?? { saved: true };
    },
    [cache, refuse],
  );
}

function useOneAtATime() {
  const running = useRef(new Map<string, Promise<TaskWriteResult>>());

  return useCallback(
    async (
      action: string,
      run: () => Promise<TaskWriteResult>,
    ): Promise<{ result: TaskWriteResult; repeated: boolean }> => {
      const same = running.current.get(action);

      if (same) {
        return { result: await same, repeated: true };
      }

      const started = run();
      running.current.set(action, started);

      try {
        return { result: await started, repeated: false };
      } finally {
        running.current.delete(action);
      }
    },
    [],
  );
}

const DAY_VIEWS: ReadonlySet<TaskQuery["view"]> = new Set(["overdue", "today"]);

function useTaskSource(
  query: TaskQuery,
  {
    also = null,
    donorId,
    askAgain = true,
  }: { also?: TaskQuery | null; donorId?: string; askAgain?: boolean },
) {
  const { profile, loading: authLoading, readFailed } = useAuth();
  const signedIn = Boolean(profile?.id);
  const cache = useMissionaryTaskCache();
  const day = useTaskDay();

  const requestFor = useCallback(
    (wanted: TaskQuery | null): TaskViewRequest | null =>
      wanted && signedIn && day
        ? {
            ...wanted,
            donorId,
            day: DAY_VIEWS.has(wanted.view) ? day : undefined,
          }
        : null,
    [day, donorId, signedIn],
  );

  const request = useMemo(() => requestFor(query), [query, requestFor]);
  const alsoRequest = useMemo(() => requestFor(also), [also, requestFor]);
  const main = useMissionaryTaskView(request);
  const second = useMissionaryTaskView(alsoRequest);
  const counts = useCounts(day, donorId, signedIn);
  const [refreshing, setRefreshing] = useState(0);
  const [refusedAt, setRefusedAt] = useState<number | null>(null);
  const answered = main.data?.read ?? 0;
  const failure = main.error ?? second.error;

  const refusalStands = refusedAt !== null && answered <= refusedAt;

  if (!refusalStands && isWorkerRecordNotSetUpError(failure)) {
    setRefusedAt(answered);
  } else if (!refusalStands && refusedAt !== null) {
    setRefusedAt(null);
  }

  const refuse = useCallback(() => {
    setRefusedAt(cache.newestRead());
    cache.cancelReads().catch(() => undefined);
  }, [cache]);

  const refresh = useCallback(async () => {
    if (!signedIn) {
      return;
    }

    setRefreshing((running) => running + 1);
    await cache.readAgain();
    setRefreshing((running) => running - 1);
  }, [cache, signedIn]);

  useAskAgainWhile(refusalStands && askAgain, refresh);

  const write = useTaskWrites(cache, refuse);
  const once = useOneAtATime();

  const changeStatus = useCallback(
    async (
      taskId: string,
      status: "completed" | "not_started",
      saved: string,
    ): Promise<boolean> => {
      const { result, repeated } = await once(`${status} ${taskId}`, () =>
        write(taskId, { method: "PATCH", change: { status } }, (ok, stored) => {
          const task = cache.find(taskId);

          if (ok && task) {
            const changed = {
              ...task,
              status,
              completed_at:
                status === "completed"
                  ? (stored?.completed_at ?? new Date().toISOString())
                  : null,
            };

            cache.changeEvery((view) => settleTask(view, changed));
          }
        }),
      );

      if (repeated) {
        return result.saved;
      }

      if (result.saved) {
        toast.success(saved);
      } else if (result.reason !== "not_set_up") {
        toast.error(result.message);
      }

      return result.saved;
    },
    [cache, once, write],
  );

  const completeTask = useCallback(
    (taskId: string) => changeStatus(taskId, "completed", "Task completed"),
    [changeStatus],
  );

  const reopenTask = useCallback(
    (taskId: string) => changeStatus(taskId, "not_started", "Task reopened"),
    [changeStatus],
  );

  const deleteTask = useCallback(
    async (taskId: string): Promise<boolean | "not_set_up" | "changed"> => {
      const { result, repeated } = await once(`delete ${taskId}`, () =>
        write(taskId, { method: "DELETE" }, (ok) => {
          if (ok) {
            cache.changeEvery((view) => removeTask(view, taskId));
          }
        }),
      );

      if (result.saved) {
        if (!repeated) {
          toast.success("Task deleted");
        }

        return true;
      }

      if (result.reason === "not_set_up") {
        return "not_set_up";
      }

      if (!repeated) {
        toast.error(result.message);
      }

      return result.reason === "changed" ? "changed" : false;
    },
    [cache, once, write],
  );

  const moveTask = useCallback(
    async (
      taskId: string,
      status: TaskStatus,
      index: number,
    ): Promise<boolean | "changed"> => {
      if (!request || !isBoardStatus(status)) {
        return false;
      }

      await cache.cancelReads();
      const before = cache.view(request);
      const moved = before && moveCard(before, taskId, status, index);

      if (!moved) {
        cache.readAgain().catch(() => undefined);

        return false;
      }

      cache.change(request, () => moved.view);

      const result = await write(
        taskId,
        {
          method: "PATCH",
          change: { status, place: moved.place },
        },
        (ok) => {
          if (!ok) {
            cache.change(request, () => before);
          }
        },
      );

      if (result.saved) {
        return true;
      }

      return result.reason === "changed" ? "changed" : false;
    },
    [cache, request, write],
  );

  const loadMore = useCallback(
    async (lane: TaskLane = "list"): Promise<void> => {
      if (!request) {
        return;
      }

      try {
        await cache.loadMore(request, lane);
      } catch (error) {
        console.error("Task page error:", error);

        if (isWorkerRecordNotSetUpError(error)) {
          refuse();
        }
      }
    },
    [cache, refuse, request],
  );

  const reading =
    signedIn &&
    (main.isPending || (also !== null && second.isPending) || refreshing > 0);

  const loading = authLoading || (reading && !refusalStands);

  return {
    view: main.data,
    secondView: second.data,
    changing: main.isPlaceholderData,
    counts,
    loading,
    error: loading ? null : (failure?.message ?? null),
    notSetUp: refusalStands,
    unavailable: !authLoading && !signedIn,
    sessionPending: authLoading,
    sessionReadFailed: readFailed,
    markNotSetUp: refuse,
    moveTask,
    deleteTask,
    completeTask,
    reopenTask,
    loadMore,
    refresh,
  };
}

export function useTasks({
  query = WHOLE_BOARD,
  askAgain,
}: { query?: TaskQuery; askAgain?: boolean } = {}) {
  const source = useTaskSource(query, { askAgain });
  const { view } = source;
  const tasks = useMemo(() => loadedTasks(view), [view]);

  return { ...source, tasks };
}

export function useDonorTasks({
  donorId,
  askAgain,
}: {
  donorId: string;
  askAgain?: boolean;
}) {
  const { view, secondView, ...source } = useTaskSource(DONOR_OPEN, {
    also: DONOR_COMPLETED,
    donorId,
    askAgain,
  });

  return {
    ...source,
    open: view?.lanes.list,
    completed: secondView?.lanes.list,
  };
}
