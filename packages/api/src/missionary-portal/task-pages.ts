import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { mapMissionaryTask } from "./model";
import type { MissionaryPortalTask } from "./model";
import {
  taskPrioritySchema,
  taskStatusSchema,
  taskTypeSchema,
} from "./task-fields";
import type { TaskPlace, TaskStatusValue } from "./task-fields";
import { ApiHttpError } from "../shared/api-http-error";
import { toApiHttpError } from "../shared/http-errors";

import type { RequestSessionClient } from "../shared/request-session-client";

const LOAD_FAILED = "Unable to load missionary tasks";
const SEARCH_LENGTH = 500;
const CURSOR_LENGTH = 1000;

const dayBound = z.iso.datetime({ offset: true });

export const taskPageQuerySchema = z.object({
  view: z.enum([
    "open",
    "overdue",
    "today",
    "completed",
    "deferred",
    "all",
    "board",
  ]),
  status: taskStatusSchema.optional(),
  type: taskTypeSchema.optional(),
  priority: taskPrioritySchema.optional(),
  donorId: z.guid().optional(),
  search: z
    .string()
    .max(SEARCH_LENGTH)
    .refine((text) => !text.includes("\u0000"), "Invalid search")
    .optional(),
  dayStart: dayBound.optional(),
  dayEnd: dayBound.optional(),
  cursor: z.string().max(CURSOR_LENGTH).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const taskCountsQuerySchema = z.object({
  dayStart: dayBound,
  dayEnd: dayBound,
  donorId: z.guid().optional(),
});

const cursorSchema = z.strictObject({
  done: z.boolean(),
  sort: z.number(),
  created: z.string(),
  id: z.guid(),
});

const cardSchema = z.object({
  id: z.string(),
  donor_id: z.string().nullable(),
  title: z.string(),
  description: z.string().nullable(),
  description_cut: z.boolean(),
  task_type: z.string(),
  status: z.string(),
  priority: z.string(),
  sort_key: z.number(),
  due_date: z.string().nullable(),
  completed_at: z.string().nullable(),
  created_at: z.string().nullable(),
  updated_at: z.string().nullable(),
  donor_named: z.boolean(),
  donor_name: z.string().nullable(),
  donor_email: z.string().nullable(),
  donor_avatar_url: z.string().nullable(),
});

const pageSchema = z.object({
  tasks: z.array(cardSchema),
  next: cursorSchema.nullable(),
});

const columnSchema = pageSchema.extend({ total: z.number() });

const boardSchema = z.object({
  columns: z.object({
    not_started: columnSchema,
    in_progress: columnSchema,
    waiting: columnSchema,
    completed: columnSchema,
  }),
  deferred: z.number(),
});

const countsSchema = z.object({
  by_status: z.object({
    not_started: z.number(),
    in_progress: z.number(),
    waiting: z.number(),
    completed: z.number(),
    deferred: z.number(),
  }),
  overdue: z.number(),
  due_today: z.number(),
  oldest_overdue: z
    .object({ id: z.string(), title: z.string(), due_date: z.string() })
    .nullable(),
});

export type TaskPageQuery = z.infer<typeof taskPageQuerySchema>;

export type MissionaryTaskCard = MissionaryPortalTask<string | null> & {
  description_cut: boolean;
};

type TaskPage = { tasks: MissionaryTaskCard[]; next: string | null };

function readCursor(cursor: string) {
  let value: unknown;

  try {
    value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf-8"));
  } catch {
    throw new ApiHttpError(400, "Invalid task cursor");
  }

  const parsed = cursorSchema.safeParse(value);

  if (!parsed.success) {
    throw new ApiHttpError(400, "Invalid task cursor");
  }

  return parsed.data;
}

function toPage(page: z.infer<typeof pageSchema>): TaskPage {
  return {
    tasks: page.tasks.map((card) => ({
      ...mapMissionaryTask({
        ...card,
        updated_at: card.updated_at ?? card.created_at,
        donor: card.donor_id
          ? {
              id: card.donor_id,
              name: card.donor_name,
              email: card.donor_email,
              avatar_url: card.donor_avatar_url,
              named_to_worker: card.donor_named,
            }
          : null,
      }),
      description_cut: card.description_cut,
    })),
    next: page.next
      ? Buffer.from(JSON.stringify(page.next)).toString("base64url")
      : null,
  };
}

function taskFailure(error: { code?: string; message: string }) {
  if (error.code === "22023") {
    return new ApiHttpError(400, "Invalid request.", undefined, undefined, {
      cause: error,
    });
  }

  if (error.code === "P0002") {
    return new ApiHttpError(
      409,
      "Your task list has changed. Refresh it and try again.",
      undefined,
      undefined,
      { cause: error },
    );
  }

  return toApiHttpError(error, LOAD_FAILED);
}

async function callTaskPage(
  sessionClient: RequestSessionClient,
  query: TaskPageQuery,
) {
  const { data, error } = await sessionClient.rpc(
    "missionary_task_page",
    rpcArgs("missionary_task_page", {
      p_view: query.view,
      p_day_start: query.dayStart,
      p_day_end: query.dayEnd,
      p_status: query.status,
      p_type: query.type,
      p_priority: query.priority,
      p_donor_id: query.donorId,
      p_search: query.search,
      p_after: query.cursor ? readCursor(query.cursor) : undefined,
      p_limit: query.limit,
    }),
  );

  if (error) {
    throw taskFailure(error);
  }

  return data;
}

export async function readTaskPage(
  sessionClient: RequestSessionClient,
  query: TaskPageQuery,
): Promise<TaskPage> {
  const page = pageSchema.safeParse(await callTaskPage(sessionClient, query));

  if (!page.success) {
    throw new ApiHttpError(500, LOAD_FAILED);
  }

  return toPage(page.data);
}

export async function readTaskBoard(
  sessionClient: RequestSessionClient,
  query: TaskPageQuery,
) {
  const board = boardSchema.safeParse(await callTaskPage(sessionClient, query));

  if (!board.success) {
    throw new ApiHttpError(500, LOAD_FAILED);
  }

  const { columns, deferred } = board.data;

  const column = (status: keyof typeof columns) => ({
    ...toPage(columns[status]),
    total: columns[status].total,
  });

  return {
    columns: {
      not_started: column("not_started"),
      in_progress: column("in_progress"),
      waiting: column("waiting"),
      completed: column("completed"),
    },
    deferred,
  };
}

export async function readTaskCounts(
  sessionClient: RequestSessionClient,
  query: z.infer<typeof taskCountsQuerySchema>,
) {
  const { data, error } = await sessionClient.rpc(
    "missionary_task_counts",
    rpcArgs("missionary_task_counts", {
      p_day_start: query.dayStart,
      p_day_end: query.dayEnd,
      p_donor_id: query.donorId,
    }),
  );

  if (error) {
    throw taskFailure(error);
  }

  const counts = countsSchema.safeParse(data);

  if (!counts.success) {
    throw new ApiHttpError(500, "Unable to count missionary tasks");
  }

  return counts.data;
}

export async function readTaskSortKey(
  sessionClient: RequestSessionClient,
  status: TaskStatusValue,
  taskId: string | null,
  place: TaskPlace,
): Promise<number> {
  const { data, error } = await sessionClient.rpc(
    "missionary_task_sort_key",
    rpcArgs("missionary_task_sort_key", {
      p_status: status,
      p_task_id: taskId,
      p_before_id: place.before_id,
      p_after_id: place.after_id,
    }),
  );

  if (error) {
    throw taskFailure(error);
  }

  const key = z.number().safeParse(data);

  if (!key.success) {
    throw new ApiHttpError(500, "Unable to place the missionary task");
  }

  return key.data;
}
