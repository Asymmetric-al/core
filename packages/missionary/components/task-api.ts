"use client";

import { settlesCommand } from "@asym/database/command-keys";
import { TaskDonorSchema, TaskSchema } from "@asym/database/missionary-tasks";
import { ownApiFetch } from "@asym/database/own-api";
import {
  forgetTaskCommand,
  rememberTaskCommand,
  taskCommandSucceeded,
} from "@asym/database/pending-task-commands";
import { readRouteRefusal } from "@asym/database/worker-record-state";
import { z } from "zod";

import type { TaskPartner } from "./task-partner-select";
import type { CommandAttempt } from "@asym/database/command-keys";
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
  title?: string;
  description?: string | null;
  task_type: TaskType;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  donor_id: string | null;
}

export class TaskRouteRefusedError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly newest: Task | null;
  readonly settled: boolean;

  constructor(
    message: string,
    status: number,
    code: string | undefined,
    newest: Task | null = null,
    settled = true,
  ) {
    super(message);
    this.name = "TaskRouteRefusedError";
    this.status = status;
    this.code = code;
    this.newest = newest;
    this.settled = settled;
  }
}

const PartnerSchema = TaskDonorSchema.extend({
  email: TaskDonorSchema.shape.email.transform((value) => value ?? undefined),
});

const SavedTaskSchema = TaskSchema.extend({
  donor: PartnerSchema.nullish(),
  auto_generation_source: z.string().nullish(),
});

const TaskSaveResponseSchema = z.object({ task: SavedTaskSchema.nullable() });

const SavedReceiptSchema = TaskSaveResponseSchema.extend({
  rowVersion: z.number().int().nullish(),
}).transform(({ task, rowVersion }) => ({
  task: task && { ...task, row_version: rowVersion ?? task.row_version },
}));

const newestTask = z
  .object({ task: SavedTaskSchema })
  .transform(({ task }) => task)
  .nullable()
  .catch(null);

const PartnersPageResponseSchema = z.object({
  donors: z.array(PartnerSchema).optional(),
  hasMore: z.boolean().optional(),
  nextOffset: z.number().nullable().optional(),
});

async function refused(response: Response, fallback: string) {
  const { error, code } = await readRouteRefusal(response, fallback);

  return new TaskRouteRefusedError(error, response.status, code);
}

export async function saveMissionaryTask(
  shown: Pick<Task, "id" | "row_version"> | null,
  task: MissionaryTaskWrite,
  { key, unsure }: CommandAttempt,
): Promise<Task | null> {
  const taskId = shown?.id ?? null;

  rememberTaskCommand({
    key,
    command: shown ? "update" : "create",
    taskId,
  });

  const response = await ownApiFetch(
    shown
      ? `/api/missionary/tasks/${encodeURIComponent(shown.id)}`
      : "/api/missionary/tasks",
    {
      method: shown ? "PATCH" : "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(
        shown ? { ...task, expectedVersion: shown.row_version } : task,
      ),
    },
  );

  if (!response.ok) {
    const newest = newestTask.parse(
      await response
        .clone()
        .json()
        .catch(() => null),
    );

    const { error, code } = await readRouteRefusal(
      response,
      shown ? "Failed to update task" : "Failed to create task",
    );

    const settled = settlesCommand(
      { status: response.status, code },
      { unsure, taskId },
    );

    if (settled) {
      forgetTaskCommand(key);
    }

    throw new TaskRouteRefusedError(
      error,
      response.status,
      code,
      newest,
      settled,
    );
  }

  const parsed = TaskSaveResponseSchema.safeParse(await response.json());

  if (!parsed.success) {
    throw new Error("The task route returned no task");
  }

  taskCommandSucceeded(key, taskId);

  return parsed.data.task;
}

export async function readSavedTask(
  key: string,
): Promise<{ task: Task | null } | null> {
  try {
    const response = await ownApiFetch(
      `/api/missionary/tasks/receipts/${encodeURIComponent(key)}`,
      { headers: { Accept: "application/json" } },
    );

    const receipt = SavedReceiptSchema.safeParse(
      response.ok ? await response.json() : null,
    );

    return receipt.success ? receipt.data : null;
  } catch {
    return null;
  }
}

const PARTNER_PAGE_SIZE = 100;

/** Every partner of the signed-in missionary, page by page, redacted. */
export async function listMissionaryTaskPartners(
  signal?: AbortSignal,
): Promise<TaskPartner[]> {
  const partners: TaskPartner[] = [];

  for (let offset = 0; ;) {
    const response = await ownApiFetch(
      `/api/missionary/donors?limit=${PARTNER_PAGE_SIZE}&offset=${offset}&view=task-picker`,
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
