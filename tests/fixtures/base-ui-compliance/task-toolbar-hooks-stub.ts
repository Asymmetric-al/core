import { useState, useSyncExternalStore } from "react";

import {
  loadedTasks,
  viewOfFullList,
} from "../../../packages/database/missionary-task-views";

import type { TaskCounts } from "../../../packages/database/missionary-tasks";
import type {
  Task,
  TaskQuery,
  useDonorTasks as ownDonorTasks,
  useTasks as ownTasks,
} from "../../../packages/lib/hooks/use-tasks";

const task: Task = {
  id: "task-toolbar-fixture",
  title: "Call partner",
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 1,
  is_auto_generated: false,
  created_at: "2026-10-04T00:00:00Z",
  updated_at: "2026-10-04T00:00:00Z",
};

function sameTitledPartnerTasks(): Task[] {
  return [
    ["anna", "Anna Reyes"],
    ["ben", "Ben Ito"],
  ].map(([key, name], index) => ({
    ...task,
    id: `task-thank-${key}`,
    title: "Thank-you call",
    task_type: "thank_you",
    sort_key: 2 + index,
    donor_id: `donor-${key}`,
    donor: { id: `donor-${key}`, name },
  }));
}

export type FixtureDeleteMode = "success" | "false" | "throw" | "deferred";

interface TaskSnapshot {
  tasks: Task[];
  loading: boolean;
  deleteMode: FixtureDeleteMode;
  deletePending: boolean;
  signedIn: boolean;
}

const params = new URLSearchParams(globalThis.location?.search);

const completedTasks = params.has("paged")
  ? Array.from({ length: 56 }, (_, index): Task => ({
      ...task,
      id: `done-${index + 1}`,
      title: `Visit ${index + 1}`,
      status: "completed",
      sort_key: index,
    }))
  : [];

let snapshot: TaskSnapshot = {
  tasks: [
    task,
    ...(params.get("duplicates") === "1" ? sameTitledPartnerTasks() : []),
    ...completedTasks,
  ],
  loading: false,
  deleteMode: "success",
  deletePending: false,
  signedIn: false,
};

const listeners = new Set<() => void>();

let pendingDelete: { id: string; resolve: (success: boolean) => void } | null =
  null;

function publish(next: TaskSnapshot) {
  snapshot = next;

  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function useTaskDeleteFixtureState() {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
}

export function setTaskDeleteFixtureMode(mode: FixtureDeleteMode) {
  if (pendingDelete) {
    return;
  }

  publish({ ...snapshot, deleteMode: mode });
}

export function setTaskLoadingFixture(loading: boolean) {
  publish({ ...snapshot, loading });
}

export function settleTaskDeleteFixture(success: boolean) {
  const pending = pendingDelete;

  if (!pending) {
    return;
  }

  pendingDelete = null;
  publish({
    ...snapshot,
    tasks: success
      ? snapshot.tasks.filter((item) => item.id !== pending.id)
      : snapshot.tasks,
    deletePending: false,
  });
  pending.resolve(success);
}

export function completeTaskDeleteFixtureFromRefresh() {
  publish({
    ...snapshot,
    tasks: snapshot.tasks.map((item) => ({ ...item, status: "completed" })),
  });
}

function record(action: string) {
  document.dispatchEvent(
    new CustomEvent("fixture-task-toolbar-action", { detail: action }),
  );
}

export function setTaskProfileFixture(signedIn: boolean) {
  publish({ ...snapshot, signedIn });
}

export function useAuth() {
  const { signedIn } = useTaskDeleteFixtureState();

  return {
    profile: signedIn ? { id: "missionary-fixture" } : null,
    loading: false,
    readFailed: false,
  };
}

function countsOf(tasks: readonly Task[]): TaskCounts {
  const count = (status: Task["status"]) =>
    tasks.filter((item) => item.status === status).length;

  return {
    by_status: {
      not_started: count("not_started"),
      in_progress: count("in_progress"),
      waiting: count("waiting"),
      completed: count("completed"),
      deferred: count("deferred"),
    },
    overdue: 0,
    due_today: 0,
    oldest_overdue: null,
  };
}

function useFixtureSource() {
  const current = useTaskDeleteFixtureState();

  return {
    counts: countsOf(current.tasks),
    changing: false,
    loading: current.loading,
    accessRefused: false,
    error: null,
    refreshError: null,
    refreshPending: current.loading,
    notSetUp: false,
    unavailable: false,
    sessionPending: false,
    sessionReadFailed: false,
    markNotSetUp: () => record("not-set-up"),
    loadMore: async () => record("load-more"),
    refresh: async () => record("refresh"),
    completeTask: async () => {
      record("complete");

      return true;
    },
    reopenTask: async () => {
      record("reopen");

      return true;
    },
    deleteTask: async ({ id }: Pick<Task, "id">) => {
      record("delete");

      if (snapshot.deleteMode === "false") {
        return false;
      }

      if (snapshot.deleteMode === "throw") {
        throw new Error("Offline fixture");
      }

      if (snapshot.deleteMode === "deferred") {
        publish({ ...snapshot, deletePending: true });

        return await new Promise<boolean>((resolve) => {
          pendingDelete = { id, resolve };
        });
      }

      publish({
        ...snapshot,
        tasks: snapshot.tasks.filter((item) => item.id !== id),
      });

      return true;
    },
    changeSeveral: async () => {
      record("change-several");

      return [];
    },
    moveTask: async () => {
      record("move");

      return true;
    },
  };
}

export function useTasks({
  query = { view: "board" },
}: { query?: TaskQuery } = {}): ReturnType<typeof ownTasks> {
  const { tasks } = useTaskDeleteFixtureState();
  const view = viewOfFullList(query, 1, tasks);

  return {
    ...useFixtureSource(),
    view,
    secondView: undefined,
    tasks: loadedTasks(view),
  };
}

export function useDonorTasks(): ReturnType<typeof ownDonorTasks> {
  const { tasks } = useTaskDeleteFixtureState();
  const [shown, setShown] = useState(5);
  const completed = viewOfFullList({ view: "completed" }, 1, tasks).lanes.list;

  return {
    ...useFixtureSource(),
    open: viewOfFullList({ view: "open" }, 1, tasks).lanes.list,
    completed: completed && {
      ...completed,
      tasks: completed.tasks.slice(0, shown),
      next: completed.tasks.length > shown ? `after-${shown}` : null,
    },
    loadMoreCompleted: async () => setShown((count) => count + 50),
  };
}
