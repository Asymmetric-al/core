import { getAuthContext } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import type { mapMissionaryTask } from "./model";
import { listMissionaryTasks } from "./service";
import { readCommandKey, sendTaskCommand } from "./task-commands";
import {
  taskPlaceSchema,
  taskPrioritySchema,
  taskStatusSchema,
  taskTypeSchema,
} from "./task-fields";
import { readTaskBoard, readTaskPage, taskPageQuerySchema } from "./task-pages";
import { ensureJsonBody } from "../shared/http-errors";
import { missionaryScope } from "../shared/missionary-authority";
import { requireRouteUuid } from "../shared/route-uuid";
import { withOperation } from "../shared/with-operation";

const createTaskSchema = z
  .object({
    title: z.string().trim().min(1).max(240),
    description: z.string().trim().max(2000).nullable().optional(),
    task_type: taskTypeSchema.default("to_do"),
    status: taskStatusSchema.default("not_started"),
    priority: taskPrioritySchema.default("none"),
    due_date: z.iso.datetime().nullable().optional(),
    donor_id: z.uuid().nullable().optional(),
    sort_key: z.number().optional(),
    place: taskPlaceSchema.optional(),
  })
  .strict()
  .refine(
    ({ place, sort_key }) => place === undefined || sort_key === undefined,
    "Give a place or a sort key, not both",
  );

export function createMissionaryTasksGetHandler(deps?: {
  mapTask?: typeof mapMissionaryTask<string>;
  readAuth?: typeof getAuthContext;
}) {
  return withOperation(
    async ({ sessionClient, auth, request }) => {
      const ctx = auth;
      const { searchParams } = new URL(request.url);

      if (searchParams.has("view")) {
        const query = taskPageQuerySchema.parse(
          Object.fromEntries(searchParams),
        );

        return NextResponse.json(
          query.view === "board"
            ? await readTaskBoard(sessionClient, query)
            : await readTaskPage(sessionClient, query),
        );
      }

      const donorId = searchParams.get("donorId");

      const tasks = await listMissionaryTasks({
        sessionClient,
        ...missionaryScope(ctx),
        donorId: donorId === null ? null : requireRouteUuid(donorId),
        mapTask: deps?.mapTask,
      });

      return NextResponse.json({ tasks });
    },
    { roleClasses: ["missionary"] },
    { readAuth: deps?.readAuth ?? getAuthContext },
  );
}

export const GET = createMissionaryTasksGetHandler();

export function createTaskPost(readAuth = getAuthContext) {
  return withOperation(
    async ({ sessionClient, auth, request, requestId }) => {
      const scope = missionaryScope(auth);
      const key = readCommandKey(request);

      const { place, ...patch } = createTaskSchema.parse(
        await ensureJsonBody(request),
      );

      const { task } = await sendTaskCommand(
        { sessionClient, ...scope },
        { key, requestId, operation: "create", patch, place },
      );

      return NextResponse.json({ task }, { status: 201 });
    },
    { roleClasses: ["missionary"] },
    { readAuth },
  );
}

export const POST = createTaskPost();
