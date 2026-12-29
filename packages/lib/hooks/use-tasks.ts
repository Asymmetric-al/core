"use client";

import {
  createCommandKeys,
  isFinalAnswer,
  settlesCommand,
  UNKNOWN_ANSWER_MESSAGE,
} from "@asym/database/command-keys";
import {
  useMissionaryTaskCache,
  useMissionaryTaskCounts,
  useMissionaryTaskView,
} from "@asym/database/hooks";
import type { MissionaryTaskCache } from "@asym/database/hooks";
import { TaskSchema } from "@asym/database/missionary-tasks";
import { readLoadFailure, readRefusalKind } from "@asym/database/load-failure";
import {
  isBoardStatus,
  loadedTasks,
  markTaskVersion,
  moveCard,
  putCard,
  removeTask,
  settleTask,
} from "@asym/database/missionary-task-views";
import type {
  CardSpot,
  TaskDay,
  TaskLane,
  TaskPlace,
  TaskViewRequest,
} from "@asym/database/missionary-task-views";
import type {
  Task,
  TaskCounts,
  TaskStatus,
  UnknownTaskCounts,
} from "@asym/database/missionary-tasks";
import {
  forgetTaskCommand,
  rememberTaskCommand,
  taskCommandSucceeded,
} from "@asym/database/pending-task-commands";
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
import { fetchJsonResult, readErrorMessage } from "../http/fetch-result";
import type { FetchFailure, FetchJsonValue } from "../http/fetch-result";

export type {
  Task,
  TaskPriority,
  TaskStatus,
  TaskType,
} from "@asym/database/missionary-tasks";

export type { TaskLane } from "@asym/database/missionary-task-views";

export type TaskQuery = Omit<TaskViewRequest, "day" | "donorId">;

export type TaskCountsState = TaskCounts | UnknownTaskCounts;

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

const refusedStatus = z.looseObject({ status: z.literal(403) });

function countsState({
  data,
  error,
  fetchStatus,
  isError,
  isFetched,
  isFetching,
}: ReturnType<typeof useMissionaryTaskCounts>): TaskCountsState {
  const pausedRefresh = isFetched && fetchStatus === "paused";

  if (!isError && !pausedRefresh) {
    return data ?? "loading";
  }

  if (isFetching && fetchStatus !== "paused") {
    return "loading";
  }

  if (isWorkerRecordNotSetUpError(error)) {
    return "not_set_up";
  }

  return refusedStatus.safeParse(error).success ? "not_allowed" : "unavailable";
}

export function useTaskCounts({ enabled = true }: { enabled?: boolean } = {}) {
  const counts = useMissionaryTaskCounts({ day: useTaskDay(), enabled });

  return countsState(counts);
}

type TaskWrite =
  | { method: "PATCH"; change: { status: TaskStatus; place?: TaskPlace } }
  | { method: "DELETE"; change?: undefined };

const storedTaskAnswer = z.object({
  rowVersion: z.number(),
  task: z
    .object({
      completed_at: z.string().nullish(),
      status: z.string().nullish(),
    })
    .nullable(),
});

type StoredTask = NonNullable<z.infer<typeof storedTaskAnswer>["task"]>;

type ShownTask = Pick<Task, "id" | "row_version">;

export type TaskRefusal = {
  saved: false;
  reason: "not_set_up" | "changed" | "gone" | "failed";
  message: string;
  newest?: Task;
};

type TaskWriteResult = { saved: true } | TaskRefusal;

export type SeveralTasksChange = { status: TaskStatus } | "delete";

export type UnchangedTask = {
  task: Task;
  reason: TaskRefusal["reason"];
  message: string;
};

const newestAnswer = z.object({ task: TaskSchema });

function newestIn(answer: FetchJsonValue): Task | undefined {
  return newestAnswer.safeParse(answer).data?.task;
}

const GONE_MESSAGE = "This task was deleted in the meantime.";

const CHANGED_SINCE_MESSAGE =
  "This was saved, but the task was changed again since.";

const DELETE_UNKNOWN_MESSAGE =
  "We couldn’t tell whether this task was deleted. Try again: that is safe.";

const DELETE_CHANGED_MESSAGE =
  "This task was changed in the meantime. It was not deleted.";

const commandKeys = createCommandKeys();

async function sendTaskWrite(
  taskId: string,
  { method, change }: TaskWrite,
  expectedVersion: number | undefined,
) {
  const body = JSON.stringify({ ...change, expectedVersion });
  const command = `${method} ${taskId} ${body}`;
  const attempt = commandKeys.attempt(command);
  const { key, unsure } = attempt;

  rememberTaskCommand({
    key,
    command: method === "DELETE" ? "delete" : "update",
    taskId,
  });

  const result = await fetchJsonResult(
    `/api/missionary/tasks/${encodeURIComponent(taskId)}`,
    {
      method,
      body,
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
    },
  );

  if (result.ok) {
    commandKeys.answered(command);
    taskCommandSucceeded(key, taskId);
  } else if (
    result.error.kind === "http" &&
    settlesCommand(
      {
        status: result.error.status,
        code: answeredCode(result.error.payload),
      },
      { unsure, taskId },
    )
  ) {
    commandKeys.answered(command);
    forgetTaskCommand(key);
  } else {
    commandKeys.lost(command, attempt);
  }

  return result;
}

function loggable(error: FetchFailure) {
  if (error.kind !== "http") {
    return { kind: error.kind };
  }

  return {
    kind: error.kind,
    status: error.status,
    code: answeredCode(error.payload),
  };
}

function failureOf(
  error: FetchFailure,
  method: TaskWrite["method"],
): TaskRefusal {
  if (isWorkerRecordNotSetUpError(error)) {
    return { saved: false, reason: "not_set_up", message: error.message };
  }

  const deleting = method === "DELETE";

  if (
    error.kind !== "http" ||
    (!isFinalAnswer(error.status) && readErrorMessage(error.payload) === null)
  ) {
    return {
      saved: false,
      reason: "failed",
      message: deleting ? DELETE_UNKNOWN_MESSAGE : UNKNOWN_ANSWER_MESSAGE,
    };
  }

  const code = answeredCode(error.payload);

  if (code === "task_changed") {
    return {
      saved: false,
      reason: "changed",
      message: deleting ? DELETE_CHANGED_MESSAGE : error.message,
      newest: newestIn(error.payload),
    };
  }

  return {
    saved: false,
    reason: code === "task_not_found" ? "gone" : "failed",
    message: error.message,
  };
}

function overtaken(
  { method, change }: TaskWrite,
  stored: StoredTask | null,
  answer: FetchJsonValue,
): TaskRefusal | null {
  if (method === "DELETE") {
    return null;
  }

  if (!stored) {
    return { saved: false, reason: "gone", message: GONE_MESSAGE };
  }

  return stored.status && stored.status !== change.status
    ? {
        saved: false,
        reason: "changed",
        message: CHANGED_SINCE_MESSAGE,
        newest: newestIn(answer),
      }
    : null;
}

function useTaskWrites(cache: MissionaryTaskCache, refuse: () => void) {
  const writes = useRef({ open: 0, readAfter: false });
  const lastWrite = useRef(new Map<string, Promise<TaskRefusal | null>>());
  const ownChanges = useRef(new Map<string, number>());

  const together = useCallback(
    async (run: () => Promise<{ refused: boolean }>) => {
      writes.current.open += 1;
      let refused = false;

      try {
        ({ refused } = await run());
      } finally {
        writes.current.open -= 1;

        if (writes.current.open === 0 && writes.current.readAfter && !refused) {
          writes.current.readAfter = false;
          cache.readAgain().catch(() => undefined);
        }
      }
    },
    [cache],
  );

  const write = useCallback(
    async (
      { id: taskId, row_version: seen }: ShownTask,
      request: TaskWrite,
      settle: (saved: boolean, stored?: StoredTask) => void,
    ): Promise<TaskWriteResult> => {
      writes.current.open += 1;
      const before = lastWrite.current.get(taskId);

      const run = async () => {
        const earlier = before ? await before : null;

        if (earlier?.reason === "changed") {
          return { failure: earlier };
        }

        let version = seen;

        for (
          let next = version;
          next !== undefined;
          next = ownChanges.current.get(`${taskId} ${next}`)
        ) {
          version = next;
        }

        const answer = await sendTaskWrite(taskId, request, version);

        if (!answer.ok) {
          console.error("Task request error:", loggable(answer.error));

          return { failure: failureOf(answer.error, request.method) };
        }

        const parsed = storedTaskAnswer.safeParse(answer.data);

        if (!parsed.success) {
          return { failure: null };
        }

        const { task: stored, rowVersion } = parsed.data;

        if (version !== undefined && rowVersion > version) {
          ownChanges.current.set(`${taskId} ${version}`, rowVersion);
        }

        return {
          failure: overtaken(request, stored, answer.data),
          stored: stored ?? undefined,
          made: { from: version, to: rowVersion },
        };
      };

      const running = run();
      const refusal = running.then(({ failure }) => failure);
      lastWrite.current.set(taskId, refusal);

      const { failure, stored, made } = await running;

      writes.current.open -= 1;
      await cache.cancelReads();

      if (made) {
        cache.changeShown((view) => markTaskVersion(view, taskId, made));
      }

      settle(failure === null, stored);

      const newest = failure?.newest;

      if (newest) {
        cache.changeShown((view) => settleTask(view, newest));
      } else if (failure?.reason === "gone") {
        cache.changeShown((view) => removeTask(view, taskId));
      }

      if (lastWrite.current.get(taskId) === refusal) {
        lastWrite.current.delete(taskId);
      }

      const refused = failure?.reason === "not_set_up";

      if (refused) {
        refuse();
      } else {
        writes.current.readAfter = true;
      }

      if (writes.current.open === 0 && !refused) {
        writes.current.readAfter = false;
        cache.readAgain().catch(() => undefined);
      }

      return failure ?? { saved: true };
    },
    [cache, refuse],
  );

  return { write, together };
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

const PAUSED_TASKS_ERROR = new Error("Could not refresh tasks.");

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
  const totals = useMissionaryTaskCounts({ day, donorId, enabled: signedIn });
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

  const refresh = useCallback(
    async (mode?: "join" | "replace") => {
      if (!signedIn) {
        return;
      }

      setRefreshing((running) => running + 1);

      try {
        await cache.readAgain(mode);
      } finally {
        setRefreshing((running) => running - 1);
      }
    },
    [cache, signedIn],
  );

  useAskAgainWhile(refusalStands && askAgain, refresh);

  const { write, together } = useTaskWrites(cache, refuse);
  const changingSeveral = useRef(false);
  const once = useOneAtATime();
  const moving = useRef(new Map<string, { home: CardSpot; waiting: number }>());

  const shownTask = useCallback(
    (taskId: string): Task | undefined =>
      [
        (request && cache.view(request)) ?? main.data,
        (alsoRequest && cache.view(alsoRequest)) ?? second.data,
      ]
        .flatMap(loadedTasks)
        .find(({ id }) => id === taskId),
    [alsoRequest, cache, main.data, request, second.data],
  );

  const taskForStatus = useCallback(
    (
      taskId: string,
      nextStatus: "completed" | "not_started",
    ): Task | undefined => {
      const views =
        nextStatus === "not_started"
          ? [
              (alsoRequest && cache.view(alsoRequest)) ?? second.data,
              (request && cache.view(request)) ?? main.data,
            ]
          : [
              (request && cache.view(request)) ?? main.data,
              (alsoRequest && cache.view(alsoRequest)) ?? second.data,
            ];

      const matches = views
        .flatMap(loadedTasks)
        .filter(({ id }) => id === taskId);

      return (
        matches.find((item) =>
          nextStatus === "not_started"
            ? item.status === "completed"
            : item.status !== "completed",
        ) ?? matches[0]
      );
    },
    [alsoRequest, cache, main.data, request, second.data],
  );

  const changeStatus = useCallback(
    async (
      taskId: string,
      status: "completed" | "not_started",
      saved: string,
    ): Promise<boolean> => {
      const { result, repeated } = await once(`${status} ${taskId}`, () =>
        write(
          taskForStatus(taskId, status) ?? { id: taskId },
          { method: "PATCH", change: { status } },
          (ok, stored) => {
            const task = taskForStatus(taskId, status);
            const card = moving.current.get(taskId);

            if (!ok || !task) {
              return;
            }

            const completed_at =
              status === "completed"
                ? (stored?.completed_at ?? new Date().toISOString())
                : null;

            if (card) {
              card.home = { status, index: 0, completed_at };
            } else {
              cache.changeShown((view) =>
                settleTask(view, { ...task, status, completed_at }),
              );
            }
          },
        ),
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
    [cache, once, taskForStatus, write],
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
    async (task: ShownTask): Promise<boolean | TaskRefusal> => {
      const { result, repeated } = await once(`delete ${task.id}`, () =>
        write(task, { method: "DELETE" }, (ok) => {
          if (ok) {
            cache.changeShown((view) => removeTask(view, task.id));
          }
        }),
      );

      const gone = !result.saved && result.reason === "gone";

      if (result.saved || gone) {
        if (!repeated) {
          toast.success(
            gone ? "This task was already deleted." : "Task deleted",
          );
        }

        return true;
      }

      if (result.reason === "changed" && !repeated) {
        toast.error(result.message);
      }

      return result;
    },
    [cache, once, write],
  );

  const moveTask = useCallback(
    async (
      taskId: string,
      status: TaskStatus,
      index: number,
    ): Promise<boolean | TaskRefusal> => {
      if (!request || !isBoardStatus(status)) {
        return false;
      }

      await cache.cancelReads();
      const before = cache.view(request);
      const task = shownTask(taskId);
      const moved = before && moveCard(before, taskId, status, index);

      if (!task || !moved) {
        cache.readAgain().catch(() => undefined);

        return false;
      }

      cache.change(request, () => moved.view);

      const card = moving.current.get(taskId) ?? {
        home: moved.from,
        waiting: 0,
      };

      card.waiting += 1;
      moving.current.set(taskId, card);

      const result = await write(
        task,
        {
          method: "PATCH",
          change: { status, place: moved.place },
        },
        (ok) => {
          card.waiting -= 1;

          if (ok) {
            card.home = moved.to;
          }

          if (card.waiting === 0) {
            cache.change(request, (view) => putCard(view, taskId, card.home));
            moving.current.delete(taskId);
          }
        },
      );

      return result.saved ? true : result;
    },
    [cache, request, shownTask, write],
  );

  const changeSeveral = useCallback(
    async (
      several: readonly Task[],
      change: SeveralTasksChange,
    ): Promise<UnchangedTask[] | null> => {
      if (changingSeveral.current) {
        return null;
      }

      changingSeveral.current = true;
      const unchanged: UnchangedTask[] = [];

      const settle = (task: Task, stored?: StoredTask) => {
        cache.changeShown((view) => {
          if (change === "delete") {
            return removeTask(view, task.id);
          }

          const { status } = change;

          return settleTask(view, {
            ...(shownTask(task.id) ?? task),
            status,
            completed_at:
              status === "completed"
                ? (stored?.completed_at ?? new Date().toISOString())
                : null,
          });
        });
      };

      const changeOne = async (task: Task): Promise<TaskWriteResult> => {
        if (
          change !== "delete" &&
          (shownTask(task.id) ?? task).status === change.status
        ) {
          return { saved: true };
        }

        const result = await write(
          task,
          change === "delete"
            ? { method: "DELETE" }
            : { method: "PATCH", change },
          (ok, stored) => {
            if (ok) {
              settle(task, stored);
            }
          },
        );

        if (result.saved || result.reason !== "gone") {
          return result;
        }

        return change === "delete"
          ? { saved: true }
          : { ...result, message: GONE_MESSAGE };
      };

      try {
        await together(async () => {
          for (const [index, task] of several.entries()) {
            const result = await changeOne(task);

            if (result.saved) {
              continue;
            }

            const { reason, message } = result;
            unchanged.push({ task, reason, message });

            if (reason === "not_set_up") {
              unchanged.push(
                ...several
                  .slice(index + 1)
                  .map((untried) => ({ task: untried, reason, message })),
              );

              return { refused: true };
            }
          }

          return { refused: false };
        });
      } finally {
        changingSeveral.current = false;
      }

      return unchanged;
    },
    [cache, shownTask, together, write],
  );

  const loadMore = useCallback(
    async (lane: TaskLane = "list", view: "main" | "second" = "main") => {
      const target = view === "second" ? alsoRequest : request;

      if (!target) {
        return;
      }

      try {
        await cache.loadMore(target, lane);
      } catch (error) {
        console.error("Task page error:", error);

        if (isWorkerRecordNotSetUpError(error)) {
          refuse();
        }
      }
    },
    [alsoRequest, cache, refuse, request],
  );

  const mainPaused = main.data !== undefined && main.fetchStatus === "paused";

  const secondPaused =
    also !== null &&
    second.data !== undefined &&
    second.fetchStatus === "paused";

  const mainFailure = readLoadFailure(
    main.error ??
      main.data?.refreshError ??
      (mainPaused ? PAUSED_TASKS_ERROR : null),
    {
      hasRows: false,
    },
  );

  const secondFailure =
    also === null
      ? { blocking: null, retained: null }
      : readLoadFailure(
          second.error ??
            second.data?.refreshError ??
            (secondPaused ? PAUSED_TASKS_ERROR : null),
          {
            hasRows: false,
          },
        );

  const blockingFailure = mainFailure.blocking ?? secondFailure.blocking;

  const [withheldMain, setWithheldMain] = useState<{
    read: number;
    errorAt: number;
    error: Error;
  } | null>(null);

  const [withheldSecond, setWithheldSecond] = useState<{
    read: number;
    errorAt: number;
    error: Error;
  } | null>(null);

  const mainSettled =
    main.isSuccess && !main.isFetching && !main.isPlaceholderData;

  const secondSettled =
    also === null ||
    (second.isSuccess && !second.isFetching && !second.isPlaceholderData);

  if (mainFailure.blocking !== null) {
    if (
      !main.isFetching &&
      (withheldMain === null ||
        withheldMain.error !== mainFailure.blocking ||
        withheldMain.errorAt !== main.errorUpdatedAt)
    ) {
      setWithheldMain({
        read: Math.max(cache.newestRead(), main.data?.read ?? 0),
        errorAt: main.errorUpdatedAt,
        error: mainFailure.blocking,
      });
    }
  } else if (
    withheldMain !== null &&
    blockingFailure === null &&
    mainSettled &&
    secondSettled &&
    (main.data?.read ?? 0) > withheldMain.read
  ) {
    setWithheldMain(null);
  }

  if (secondFailure.blocking !== null) {
    if (
      !second.isFetching &&
      (withheldSecond === null ||
        withheldSecond.error !== secondFailure.blocking ||
        withheldSecond.errorAt !== second.errorUpdatedAt)
    ) {
      setWithheldSecond({
        read: Math.max(cache.newestRead(), second.data?.read ?? 0),
        errorAt: second.errorUpdatedAt,
        error: secondFailure.blocking,
      });
    }
  } else if (
    withheldSecond !== null &&
    blockingFailure === null &&
    mainSettled &&
    secondSettled &&
    (second.data?.read ?? 0) > withheldSecond.read
  ) {
    setWithheldSecond(null);
  }

  const hideViews =
    blockingFailure !== null ||
    withheldMain !== null ||
    withheldSecond !== null;

  const awaitingFreshView = hideViews && blockingFailure === null;

  const reading =
    signedIn &&
    (main.isPending ||
      (also !== null && second.isPending) ||
      refreshing > 0 ||
      awaitingFreshView);

  const loading = authLoading || (reading && !refusalStands);

  return {
    view: hideViews ? undefined : main.data,
    secondView: hideViews ? undefined : second.data,
    changing: !hideViews && main.isPlaceholderData,
    counts: countsState(totals),
    loading,
    refreshPending: loading,
    accessRefused:
      readRefusalKind(mainFailure.blocking) !== null ||
      readRefusalKind(secondFailure.blocking) !== null,
    error: loading ? null : (blockingFailure?.message ?? null),
    refreshError: null,
    notSetUp: refusalStands,
    unavailable: !authLoading && !signedIn,
    sessionPending: authLoading,
    sessionReadFailed: readFailed,
    markNotSetUp: refuse,
    moveTask,
    deleteTask,
    changeSeveral,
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
    loadMoreCompleted: () => source.loadMore("list", "second"),
  };
}
