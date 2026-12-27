import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { act, configure, render, waitFor } from "@testing-library/react";
import { onTestFinished } from "vitest";
import type { Task, TaskStatus } from "@asym/lib/hooks/use-tasks";
import type { ReactElement } from "react";

type Row = Pick<
  Task,
  | "id"
  | "title"
  | "description"
  | "donor"
  | "donor_id"
  | "task_type"
  | "priority"
  | "due_date"
  | "completed_at"
  | "sort_key"
  | "created_at"
> & { status: string };

configure({ asyncUtilTimeout: 10_000 });

const TASKS_PATH = "/api/missionary/tasks";

const COLUMNS = ["not_started", "in_progress", "waiting", "completed"] as const;

function isOpen({ status }: Row) {
  return status !== "completed" && status !== "deferred";
}

function isDueBetween(row: Row, start: string | null, end: string | null) {
  if (!row.due_date) {
    return false;
  }

  const due = new Date(row.due_date).getTime();

  return (
    (start === null || due >= new Date(start).getTime()) &&
    (end === null || due < new Date(end).getTime())
  );
}

function isInView(row: Row, params: URLSearchParams) {
  const view = params.get("view");
  const start = params.get("dayStart");
  const end = params.get("dayEnd");

  if (view === "overdue" || view === "today") {
    if (start === null || end === null) {
      throw new Error(`The ${view} view needs the limits of the day`);
    }

    return (
      isOpen(row) &&
      (view === "overdue"
        ? isDueBetween(row, null, start)
        : isDueBetween(row, start, end))
    );
  }

  if (view === "open") {
    return isOpen(row);
  }

  if (view === "completed" || view === "deferred") {
    return row.status === view;
  }

  if (view === "all" || view === "board") {
    return true;
  }

  throw new Error(`Unknown task view ${String(view)}`);
}

function matches(row: Row, params: URLSearchParams) {
  const search = params.get("search")?.toLowerCase() ?? "";
  const status = params.get("status");

  return (
    (!params.has("type") || row.task_type === params.get("type")) &&
    (!params.has("priority") || row.priority === params.get("priority")) &&
    (!params.has("donorId") || row.donor_id === params.get("donorId")) &&
    (status === null || row.status === status) &&
    [row.title, row.description, row.donor?.name].some((text) =>
      (text ?? "").toLowerCase().includes(search),
    )
  );
}

function inServerOrder(rows: readonly Row[]) {
  return rows.toSorted(
    (left, right) =>
      Number(left.status === "completed") -
        Number(right.status === "completed") ||
      left.sort_key - right.sort_key ||
      (right.created_at ?? "").localeCompare(left.created_at ?? "") ||
      left.id.localeCompare(right.id),
  );
}

function pageOf(rows: readonly Row[], limit: number, cursor: string | null) {
  const from = cursor === null ? 0 : Number(cursor.replace("after-", ""));
  const to = from + limit;

  return {
    tasks: rows.slice(from, to),
    next: to < rows.length ? `after-${to}` : null,
  };
}

export function taskViewAnswer(path: string, tasks: readonly Row[]) {
  const params = new URL(path, "https://core.test").searchParams;
  const limit = Number(params.get("limit") ?? 50);

  const found = inServerOrder(
    tasks.filter((row) => isInView(row, params) && matches(row, params)),
  );

  if (params.get("view") !== "board") {
    return Response.json(pageOf(found, limit, params.get("cursor")));
  }

  return Response.json({
    columns: Object.fromEntries(
      COLUMNS.map((status) => {
        const column = found.filter((row) => row.status === status);

        return [
          status,
          { ...pageOf(column, limit, null), total: column.length },
        ];
      }),
    ),
    deferred: found.filter(({ status }) => status === "deferred").length,
  });
}

export function taskCountsAnswer(path: string, tasks: readonly Row[]) {
  const params = new URL(path, "https://core.test").searchParams;
  const start = params.get("dayStart");
  const end = params.get("dayEnd");

  if (start === null || end === null) {
    throw new Error("Task counts need the limits of the day");
  }

  const own = tasks.filter(
    (row) => !params.has("donorId") || row.donor_id === params.get("donorId"),
  );

  const overdue = own
    .filter((row) => isOpen(row) && isDueBetween(row, null, start))
    .toSorted((left, right) =>
      (left.due_date ?? "").localeCompare(right.due_date ?? ""),
    );

  const oldest = overdue[0];

  const count = (status: TaskStatus) =>
    own.filter((row) => row.status === status).length;

  return Response.json({
    by_status: {
      not_started: count("not_started"),
      in_progress: count("in_progress"),
      waiting: count("waiting"),
      completed: count("completed"),
      deferred: count("deferred"),
    },
    overdue: overdue.length,
    due_today: own.filter((row) => isOpen(row) && isDueBetween(row, start, end))
      .length,
    oldest_overdue: oldest
      ? { id: oldest.id, title: oldest.title, due_date: oldest.due_date }
      : null,
  });
}

export function isTaskCountsRead(path: string, method = "GET") {
  return method === "GET" && path.startsWith(`${TASKS_PATH}/counts?`);
}

export function isTaskViewRead(path: string, method = "GET") {
  return method === "GET" && path.startsWith(`${TASKS_PATH}?view=`);
}

export function answerTaskRead(
  path: string,
  method: string | undefined,
  tasks: readonly Row[],
): Response | undefined {
  if (isTaskCountsRead(path, method)) {
    return taskCountsAnswer(path, tasks);
  }

  return isTaskViewRead(path, method) ? taskViewAnswer(path, tasks) : undefined;
}

export function renderWithQueries(page: ReactElement) {
  onTestFinished(() => getQueryClient().clear());

  return render(page, { wrapper: QueryProvider });
}

function openTaskReads() {
  const reads = getQueryClient()
    .getQueryCache()
    .findAll({ queryKey: ["missionary", "tasks"] })
    .filter((read) => !read.isDisabled());

  return reads.length === 0
    ? "not started"
    : reads.filter(
        ({ state }) =>
          state.fetchFailureCount === 0 &&
          (state.fetchStatus !== "idle" || state.status === "pending"),
      ).length;
}

export async function taskReadsAnswered() {
  await waitFor(() => {
    const open = openTaskReads();

    if (open !== 0) {
      throw new Error(`Task reads still open: ${open}`);
    }
  });
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

export async function renderLoaded(page: ReactElement) {
  const view = renderWithQueries(page);
  await taskReadsAnswered();

  return view;
}
