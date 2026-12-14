"use client";

import { ownApiFetch } from "@asym/database/own-api";
import { readRouteRefusal } from "@asym/database/worker-record-state";
import { z } from "zod";

import type { TaskPartner } from "./task-partner-select";
import type { Task, TaskPriority, TaskStatus, TaskType } from "../types";

/**
 * The task dialog's server commands (plan 5.2, "The browser data layer is
 * scoped…"; WP2b, AL-2675): the modules that once read tables in the browser
 * moved behind server commands, and no page makes a database client now.
 *
 * Tasks are created and changed through the missionary workspace's task
 * routes, which take the missionary and the tenant from the request's
 * resolved assignment and check the partner against them; the collection
 * registry marks `missionary_tasks` as server-command owned. The partner
 * list is the workspace's redacted partner list, so a partner who gives
 * anonymously is never named here. Both go through the own-API wrapper, which
 * sends the document's tenant and assignment.
 */

/** The task fields the task routes store. */
export interface MissionaryTaskWrite {
  title: string;
  description: string | null;
  task_type: TaskType;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  donor_id: string | null;
}

export class TaskRouteRefusedError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(message: string, status: number, code: string | undefined) {
    super(message);
    this.name = "TaskRouteRefusedError";
    this.status = status;
    this.code = code;
  }
}

export { TaskRouteRefusedError as TaskRouteRefused };

const TaskDonorSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  email: z
    .string()
    .nullable()
    .optional()
    .transform((value) => value ?? undefined),
  avatar_url: z.string().nullable().optional(),
});

const TaskSchema = z.looseObject({
  id: z.string(),
  donor_id: z.string().nullable().optional(),
  donor: TaskDonorSchema.nullable().optional(),
  title: z.string(),
  description: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  task_type: z.enum([
    "call",
    "email",
    "to_do",
    "follow_up",
    "thank_you",
    "meeting",
  ]),
  status: z.enum([
    "not_started",
    "in_progress",
    "waiting",
    "completed",
    "deferred",
  ]),
  priority: z.enum(["none", "low", "medium", "high"]),
  due_date: z.string().nullable().optional(),
  reminder_date: z.string().nullable().optional(),
  completed_at: z.string().nullable().optional(),
  sort_key: z.number(),
  is_auto_generated: z.boolean(),
  auto_generation_source: z.string().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});

const TaskSaveResponseSchema = z.object({
  task: TaskSchema.optional(),
});

const PartnersPageResponseSchema = z.object({
  donors: z.array(TaskDonorSchema).optional(),
  hasMore: z.boolean().optional(),
  nextOffset: z.number().nullable().optional(),
});

async function refused(response: Response, fallback: string) {
  const { error, code } = await readRouteRefusal(response, fallback);

  return new TaskRouteRefusedError(error, response.status, code);
}

/** Creates a task, or changes `taskId`'s, and returns it as the route stored it. */
export async function saveMissionaryTask(
  taskId: string | null,
  task: MissionaryTaskWrite,
): Promise<Task> {
  const response = await ownApiFetch(
    taskId
      ? `/api/missionary/tasks/${encodeURIComponent(taskId)}`
      : "/api/missionary/tasks",
    {
      method: taskId ? "PATCH" : "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(task),
    },
  );

  if (!response.ok) {
    throw await refused(
      response,
      taskId ? "Failed to update task" : "Failed to create task",
    );
  }

  const parsed = TaskSaveResponseSchema.safeParse(await response.json());

  if (!parsed.success || !parsed.data.task) {
    throw new Error("The task route returned no task");
  }

  return parsed.data.task;
}

const PARTNER_PAGE_SIZE = 100;

/** Every partner of the signed-in missionary, page by page, redacted. */
export async function listMissionaryTaskPartners(
  signal?: AbortSignal,
): Promise<TaskPartner[]> {
  const partners: TaskPartner[] = [];

  for (let offset = 0; ;) {
    const response = await ownApiFetch(
      `/api/missionary/donors?limit=${PARTNER_PAGE_SIZE}&offset=${offset}`,
      { headers: { Accept: "application/json" }, signal },
    );

    if (!response.ok) {
      throw await refused(response, "Failed to load partners");
    }

    const parsed = PartnersPageResponseSchema.safeParse(await response.json());

    if (!parsed.success) {
      throw new Error("The partners route returned an invalid partners page");
    }

    const page = parsed.data;

    for (const donor of page.donors ?? []) {
      partners.push({
        id: donor.id,
        name: donor.name,
        email: donor.email,
        avatar_url: donor.avatar_url ?? null,
      });
    }

    if (
      !page.hasMore ||
      page.nextOffset === null ||
      page.nextOffset === undefined
    ) {
      return partners;
    }

    offset = page.nextOffset;
  }
}
