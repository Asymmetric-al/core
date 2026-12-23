import { getAuthContext } from "@asym/auth/context";
import type { JsonObject } from "@asym/database/types";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { writeMissionaryTask } from "./service";
import {
  taskPlaceSchema,
  taskPrioritySchema,
  taskStatusSchema,
  taskTypeSchema,
} from "./task-fields";
import { readTaskSortKey } from "./task-pages";
import { ensureJsonBody } from "../shared/http-errors";
import { missionaryScope } from "../shared/missionary-authority";
import { requireRouteUuid } from "../shared/route-uuid";
import { withOperation } from "../shared/with-operation";

const updateTaskSchema = z
  .object({
    title: z.string().trim().min(1).max(240).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    task_type: taskTypeSchema.optional(),
    status: taskStatusSchema.optional(),
    priority: taskPrioritySchema.optional(),
    due_date: z.iso.datetime().nullable().optional(),
    donor_id: z.uuid().nullable().optional(),
    sort_key: z.number().optional(),
    place: taskPlaceSchema.optional(),
  })
  .strict()
  .refine(
    ({ place, sort_key }) => place === undefined || sort_key === undefined,
    "Give a place or a sort key, not both",
  )
  .refine(
    ({ place, status }) => place === undefined || status !== undefined,
    "A place needs the status of its column",
  );

type TaskParams = { params: Promise<{ taskId: string }> };

function taskUpdateFromInput(
  input: z.infer<typeof updateTaskSchema>,
): JsonObject {
  const update: JsonObject = {};
  update.updated_at = new Date().toISOString();

  if (input.title !== undefined) {
    update.title = input.title;
  }

  if (input.description !== undefined) {
    update.description = input.description ?? null;
  }

  if (input.task_type !== undefined) {
    update.task_type = input.task_type;
  }

  if (input.status !== undefined) {
    update.status = input.status;
    update.completed_at =
      input.status === "completed" ? new Date().toISOString() : null;
  }

  if (input.priority !== undefined) {
    update.priority = input.priority;
  }

  if (input.due_date !== undefined) {
    update.due_date = input.due_date;
  }

  if (input.donor_id !== undefined) {
    update.donor_id = input.donor_id;
  }

  if (input.sort_key !== undefined) {
    update.sort_key = input.sort_key;
  }

  return update;
}

export function createTaskPatch(readAuth = getAuthContext) {
  return withOperation<TaskParams>(
    async ({ sessionClient, auth, request }, routeContext) => {
      const params = await routeContext?.params;
      const taskId = params?.taskId ?? "";
      const scope = missionaryScope(auth);
      const input = updateTaskSchema.parse(await ensureJsonBody(request));
      const id = requireRouteUuid(taskId);
      const update = taskUpdateFromInput(input);

      if (input.place && input.status) {
        update.sort_key = await readTaskSortKey(
          sessionClient,
          input.status,
          id,
          input.place,
        );
      }

      const task = await writeMissionaryTask(
        { sessionClient, ...scope },
        "update",
        id,
        update,
      );

      return NextResponse.json({ task });
    },
    { roleClasses: ["missionary"] },
    { readAuth },
  );
}

const patchTaskHandler = createTaskPatch();

const deleteTaskHandler = withOperation<TaskParams>(
  async ({ sessionClient, auth }, routeContext) => {
    const params = await routeContext?.params;
    const taskId = params?.taskId ?? "";
    await writeMissionaryTask(
      { sessionClient, ...missionaryScope(auth) },
      "delete",
      requireRouteUuid(taskId),
    );

    return NextResponse.json({ success: true });
  },
  { roleClasses: ["missionary"] },
);

export function PATCH(request: NextRequest, context: TaskParams) {
  return patchTaskHandler(request, context);
}

export function DELETE(request: NextRequest, context: TaskParams) {
  return deleteTaskHandler(request, context);
}
