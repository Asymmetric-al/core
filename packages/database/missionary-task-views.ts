import type {
  Task,
  TaskPriority,
  TaskStatus,
  TaskType,
} from "./missionary-tasks";

export const BOARD_STATUSES = [
  "not_started",
  "in_progress",
  "waiting",
  "completed",
] as const satisfies readonly TaskStatus[];

export type BoardStatus = (typeof BOARD_STATUSES)[number];

export type TaskLane = BoardStatus | "list";

export type TaskListView =
  | "open"
  | "overdue"
  | "today"
  | "completed"
  | "deferred"
  | "all";

export type TaskDay = { start: string; end: string };

export type TaskViewRequest = {
  view: TaskListView | "board";
  type?: TaskType;
  priority?: TaskPriority;
  donorId?: string;
  search?: string;
  day?: TaskDay;
  limit?: number;
};

export type LoadedLane = {
  tasks: Task[];
  next: string | null;
  total: number | null;
  more: "idle" | "loading" | "failed";
  hasLoadedMore?: boolean;
};

export type LoadedTaskView = {
  request: TaskViewRequest;
  read: number;
  refreshError?: Error;
  lanes: Partial<Record<TaskLane, LoadedLane>>;
  deferred: number;
};

export type CardSpot = {
  status: BoardStatus;
  index: number;
  completed_at: Task["completed_at"];
};

export type TaskPlace = { before_id: string | null; after_id: string | null };

const LANES: readonly TaskLane[] = [...BOARD_STATUSES, "list"];

export function isBoardStatus(status: TaskStatus): status is BoardStatus {
  return status !== "deferred";
}

function createdTime({ created_at }: Task): number {
  return created_at ? Date.parse(created_at) : Number.NEGATIVE_INFINITY;
}

function byListOrder(left: Task, right: Task): number {
  const byDone =
    Number(left.status === "completed") - Number(right.status === "completed");

  if (byDone !== 0) {
    return byDone;
  }

  if (left.sort_key !== right.sort_key) {
    return left.sort_key - right.sort_key;
  }

  const leftTime = createdTime(left);
  const rightTime = createdTime(right);

  if (leftTime !== rightTime) {
    return leftTime > rightTime ? -1 : 1;
  }

  return left.id < right.id ? -1 : 1;
}

function isInListView(
  view: TaskListView,
  task: Task,
  day: TaskDay | undefined,
): boolean {
  const open = task.status !== "completed" && task.status !== "deferred";
  const due = task.due_date ? Date.parse(task.due_date) : Number.NaN;

  switch (view) {
    case "all": {
      return true;
    }

    case "open": {
      return open;
    }

    case "completed":
    case "deferred": {
      return task.status === view;
    }

    case "overdue": {
      return open && day !== undefined && due < Date.parse(day.start);
    }

    case "today": {
      return (
        open &&
        day !== undefined &&
        due >= Date.parse(day.start) &&
        due < Date.parse(day.end)
      );
    }

    default: {
      const exhaustive: never = view;
      throw new Error(`Unhandled task view: ${String(exhaustive)}`);
    }
  }
}

function laneFor(request: TaskViewRequest, task: Task): TaskLane | null {
  if (
    (request.type && task.task_type !== request.type) ||
    (request.priority && task.priority !== request.priority) ||
    (request.donorId && task.donor_id !== request.donorId)
  ) {
    return null;
  }

  if (request.view === "board") {
    return isBoardStatus(task.status) ? task.status : null;
  }

  return isInListView(request.view, task, request.day) ? "list" : null;
}

function changeLanes(
  view: LoadedTaskView,
  change: (lane: LoadedLane, name: TaskLane) => LoadedLane,
): LoadedTaskView {
  const lanes: LoadedTaskView["lanes"] = {};

  for (const name of LANES) {
    const lane = view.lanes[name];

    if (lane) {
      lanes[name] = change(lane, name);
    }
  }

  return { ...view, lanes };
}

export function loadedTasks(view: LoadedTaskView | undefined): Task[] {
  return LANES.flatMap((name) => view?.lanes[name]?.tasks ?? []);
}

function without(lane: LoadedLane, taskId: string): LoadedLane {
  const tasks = lane.tasks.filter(({ id }) => id !== taskId);

  return tasks.length === lane.tasks.length
    ? lane
    : {
        ...lane,
        tasks,
        total: lane.total === null ? null : lane.total - 1,
      };
}

function withTaskAt(lane: LoadedLane, task: Task, index: number): LoadedLane {
  return {
    ...lane,
    tasks: [...lane.tasks.slice(0, index), task, ...lane.tasks.slice(index)],
    total: lane.total === null ? null : lane.total + 1,
  };
}

export function removeTask(
  view: LoadedTaskView,
  taskId: string,
): LoadedTaskView {
  return changeLanes(view, (lane) => without(lane, taskId));
}

export function markTaskVersion(
  view: LoadedTaskView,
  taskId: string,
  { from, to }: { from: number | undefined; to: number },
): LoadedTaskView {
  return changeLanes(view, (lane) => ({
    ...lane,
    tasks: lane.tasks.map((task) =>
      task.id === taskId && task.row_version === from
        ? { ...task, row_version: to }
        : task,
    ),
  }));
}

export function settleTask(view: LoadedTaskView, task: Task): LoadedTaskView {
  const shown = loadedTasks(view).some(({ id }) => id === task.id);

  const target =
    shown || !view.request.search ? laneFor(view.request, task) : null;

  return changeLanes(view, (lane, name) => {
    const rest = without(lane, task.id);

    if (name !== target) {
      return rest;
    }

    const index = rest.tasks.findIndex((other) => byListOrder(task, other) < 0);

    if (index !== -1) {
      return withTaskAt(rest, task, index);
    }

    return rest.next === null
      ? withTaskAt(rest, task, rest.tasks.length)
      : { ...rest, total: rest.total === null ? null : rest.total + 1 };
  });
}

export function putCard(
  view: LoadedTaskView,
  taskId: string,
  { status, index, completed_at }: CardSpot,
): LoadedTaskView {
  const task = loadedTasks(view).find(({ id }) => id === taskId);

  if (!task) {
    return view;
  }

  return changeLanes(view, (lane, name) => {
    const rest = without(lane, taskId);

    return name === status
      ? withTaskAt(rest, { ...task, status, completed_at }, index)
      : rest;
  });
}

export function moveCard(
  view: LoadedTaskView,
  taskId: string,
  status: BoardStatus,
  index: number,
): {
  view: LoadedTaskView;
  place: TaskPlace;
  from: CardSpot;
  to: CardSpot;
} | null {
  const task = loadedTasks(view).find(({ id }) => id === taskId);
  const column = view.lanes[status];

  if (!task || !column || !isBoardStatus(task.status)) {
    return null;
  }

  const others = column.tasks.filter(({ id }) => id !== taskId);

  if (!Number.isInteger(index) || index < 0 || index > others.length) {
    return null;
  }

  const to: CardSpot = {
    status,
    index,
    completed_at: status === "completed" ? new Date().toISOString() : null,
  };

  return {
    view: putCard(view, taskId, to),
    from: {
      status: task.status,
      index:
        view.lanes[task.status]?.tasks.findIndex(({ id }) => id === taskId) ??
        0,
      completed_at: task.completed_at,
    },
    to,
    place: {
      before_id: others[index - 1]?.id ?? null,
      after_id: others[index]?.id ?? null,
    },
  };
}

export function markLoadingMore(
  view: LoadedTaskView,
  name: TaskLane,
  more: LoadedLane["more"],
): LoadedTaskView {
  return changeLanes(view, (lane, other) =>
    other === name ? { ...lane, more } : lane,
  );
}

export function appendTasks(
  view: LoadedTaskView,
  name: TaskLane,
  cursor: string,
  page: { tasks: Task[]; next: string | null },
): LoadedTaskView {
  const shown = new Set(loadedTasks(view).map(({ id }) => id));

  return changeLanes(view, (lane, other) =>
    other === name && lane.next === cursor
      ? {
          ...lane,
          tasks: [
            ...lane.tasks,
            ...page.tasks.filter(({ id }) => !shown.has(id)),
          ],
          next: page.next,
          more: "idle",
          hasLoadedMore: true,
        }
      : lane,
  );
}

function includesSearch(task: Task, search: string): boolean {
  return [task.title, task.description, task.donor?.name].some((text) =>
    text?.toLowerCase().includes(search),
  );
}

export function viewOfFullList(
  request: TaskViewRequest,
  read: number,
  tasks: readonly Task[],
): LoadedTaskView {
  const search = request.search?.toLowerCase() ?? "";
  const names = request.view === "board" ? BOARD_STATUSES : (["list"] as const);
  const lanes: LoadedTaskView["lanes"] = {};

  const found = tasks.filter((task) => includesSearch(task, search));
  found.sort(byListOrder);

  for (const name of names) {
    const own = found.filter((task) => laneFor(request, task) === name);
    lanes[name] = { tasks: own, next: null, total: own.length, more: "idle" };
  }

  return {
    request,
    read,
    lanes,
    deferred: found.filter(
      (task) =>
        task.status === "deferred" &&
        laneFor({ ...request, view: "all" }, task) !== null,
    ).length,
  };
}
