import { getAuthContext } from "@asym/auth/context";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import {
  expectedVersionSchema,
  readCommandKey,
  sendTaskCommand,
  taskChangedResponse,
} from "./task-commands";
import {
  taskPlaceSchema,
  taskPrioritySchema,
  taskStatusSchema,
  taskTypeSchema,
} from "./task-fields";
import { ensureJsonBody } from "../shared/http-errors";
import { missionaryScope } from "../shared/missionary-authority";
import { requireRouteUuid } from "../shared/route-uuid";
import { withOperation } from "../shared/with-operation";

const updateTaskSchema = z
  .object({
    expectedVersion: expectedVersionSchema,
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

const deleteTaskSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
});

type TaskParams = { params: Promise<{ taskId: string }> };

export function createTaskPatch(readAuth = getAuthContext) {
  return withOperation<TaskParams>(
    async ({ sessionClient, auth, request, requestId }, routeContext) => {
      const params = await routeContext?.params;
      const scope = missionaryScope(auth);
      const taskId = requireRouteUuid(params?.taskId ?? "");
      const key = readCommandKey(request);

      const { expectedVersion, place, ...patch } = updateTaskSchema.parse(
        await ensureJsonBody(request),
      );

      const { outcome, task } = await sendTaskCommand(
        { sessionClient, ...scope },
        {
          key,
          requestId,
          operation: "update",
          taskId,
          expectedVersion,
          patch,
          place,
        },
      );

      return outcome === "changed"
        ? taskChangedResponse(task)
        : NextResponse.json({ task });
    },
    { roleClasses: ["missionary"] },
    { readAuth },
  );
}

const patchTaskHandler = createTaskPatch();

const deleteTaskHandler = withOperation<TaskParams>(
  async ({ sessionClient, auth, request, requestId }, routeContext) => {
    const params = await routeContext?.params;
    const scope = missionaryScope(auth);
    const taskId = requireRouteUuid(params?.taskId ?? "");
    const key = readCommandKey(request);

    const { expectedVersion } = deleteTaskSchema.parse(
      await ensureJsonBody(request),
    );

    const { outcome, task } = await sendTaskCommand(
      { sessionClient, ...scope },
      {
        key,
        requestId,
        operation: "delete",
        taskId,
        expectedVersion,
      },
    );

    return outcome === "changed"
      ? taskChangedResponse(task)
      : NextResponse.json({ success: true });
  },
  { roleClasses: ["missionary"] },
);

export function PATCH(request: NextRequest, context: TaskParams) {
  return patchTaskHandler(request, context);
}

export function DELETE(request: NextRequest, context: TaskParams) {
  return deleteTaskHandler(request, context);
}
