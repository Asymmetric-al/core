import { rpcArgs, toJsonObject } from "@asym/database/types";
import type { JsonObject } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { mapMissionaryTask } from "./model";
import type { MissionaryPortalTask, MissionaryPortalTaskRow } from "./model";
import type { TaskPlace } from "./task-fields";
import { taskFailure } from "./task-pages";
import {
  ApiHttpError,
  ensureJsonBody,
  logApiError,
  WORKER_RECORD_NOT_SET_UP_HINT,
} from "../shared/http-errors";

import type { RequestSessionClient } from "../shared/request-session-client";

const COMMAND_KEY =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const KEY_CONFLICT_HINT = "task_command_key";
const SAVE_FAILED = "Unable to save the missionary task";

const storedTaskSchema = z.object({
  id: z.string(),
  donor_id: z.string().nullable(),
  title: z.string(),
  description: z.string().nullable(),
  task_type: z.string().nullable(),
  status: z.string().nullable(),
  priority: z.string().nullable(),
  sort_key: z.number().nullable(),
  due_date: z.string().nullable(),
  completed_at: z.string().nullable(),
  created_at: z.string().nullable(),
  updated_at: z.string().nullable(),
  row_version: z.number(),
});

const commandAnswerSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("done"),
    row_version: z.number(),
    task: storedTaskSchema.nullable(),
  }),
  z.object({ outcome: z.literal("changed"), task: storedTaskSchema }),
  z.object({ outcome: z.literal("not_found") }),
]);

const receiptSchema = z.object({
  status: z.string(),
  task_id: z.string(),
  row_version: z.number(),
  task: storedTaskSchema.nullable(),
});

type AnsweredTask = MissionaryPortalTask<string | null>;

type CommandCaller = {
  sessionClient: RequestSessionClient;
  tenantId: string;
};

type TaskCommand = {
  key: string;
  requestId: string;
  operation: "create" | "update" | "delete";
  taskId?: string;
  expectedVersion?: number;
  patch?: JsonObject;
  place?: TaskPlace;
};

type CommandAnswer = {
  outcome: "done" | "changed";
  rowVersion?: number;
  task: AnsweredTask | null;
};

export const expectedVersionSchema = z.number().int().positive();

const noVersionNamed = z.looseObject({
  expectedVersion: z.null().optional(),
});

function pageOutOfDate(
  code: "idempotency_key_required" | "expected_version_required",
) {
  return new ApiHttpError(
    400,
    "This page is out of date. Refresh it and try again.",
    undefined,
    code,
  );
}

export async function readVersionedBody(request: Request) {
  const body = await ensureJsonBody(request);

  if (noVersionNamed.safeParse(body).success) {
    throw pageOutOfDate("expected_version_required");
  }

  return body;
}

export function readCommandKey(request: Request): string {
  const sent = request.headers.get("idempotency-key")?.trim();

  if (!sent || !COMMAND_KEY.test(sent)) {
    throw pageOutOfDate("idempotency_key_required");
  }

  return sent.toLowerCase();
}

async function readPartner(
  sessionClient: RequestSessionClient,
  donorId: string,
): Promise<MissionaryPortalTaskRow["donor"]> {
  try {
    const { data, error } = await sessionClient
      .rpc("missionary_supporter_names", { p_donor_ids: [donorId] })
      .maybeSingle();

    if (error && error.code !== "PGRST116") {
      logApiError("missionary_portal.task_donor_enrichment", error);

      return null;
    }

    return data
      ? { ...data, named_to_worker: true }
      : {
          id: donorId,
          name: null,
          email: null,
          avatar_url: null,
          named_to_worker: false,
        };
  } catch (error) {
    logApiError("missionary_portal.task_donor_enrichment", error);

    return null;
  }
}

async function answeredTask(
  sessionClient: RequestSessionClient,
  row: z.infer<typeof storedTaskSchema>,
): Promise<AnsweredTask> {
  return mapMissionaryTask({
    ...row,
    updated_at: row.updated_at ?? row.created_at,
    donor: row.donor_id ? await readPartner(sessionClient, row.donor_id) : null,
  });
}

export async function sendTaskCommand(
  { sessionClient, tenantId }: CommandCaller,
  command: TaskCommand,
): Promise<CommandAnswer> {
  const { data, error } = await sessionClient.rpc(
    "missionary_task_command",
    rpcArgs("missionary_task_command", {
      p_tenant_id: tenantId,
      p_command_id: command.key,
      p_operation: command.operation,
      p_task_id: command.taskId,
      p_expected_version: command.expectedVersion,
      p_patch: toJsonObject(command.patch ?? {}),
      p_place: command.place,
      p_request_id: command.requestId,
    }),
  );

  if (error) {
    if (error.hint === KEY_CONFLICT_HINT) {
      throw new ApiHttpError(
        409,
        "This was already sent with other details. Refresh the list to see what was saved.",
        undefined,
        "idempotency_conflict",
        { cause: error },
      );
    }

    throw taskFailure(error, SAVE_FAILED);
  }

  const answer = commandAnswerSchema.safeParse(data);

  if (!answer.success) {
    throw new ApiHttpError(500, SAVE_FAILED);
  }

  if (answer.data.outcome === "not_found") {
    throw new ApiHttpError(
      404,
      "Missionary task or donor relationship not found",
      undefined,
      "task_not_found",
    );
  }

  return {
    outcome: answer.data.outcome,
    rowVersion:
      answer.data.outcome === "done" ? answer.data.row_version : undefined,
    task: answer.data.task
      ? await answeredTask(sessionClient, answer.data.task)
      : null,
  };
}

export function taskChangedResponse(task: AnsweredTask | null) {
  return NextResponse.json(
    {
      code: "task_changed",
      error:
        "This task was changed in the meantime. Nothing of yours was saved.",
      task,
    },
    { status: 409 },
  );
}

export async function readTaskReceipt(
  { sessionClient, tenantId }: CommandCaller,
  key: string,
) {
  const hidden = new ApiHttpError(
    404,
    "Receipt not found",
    undefined,
    "receipt_not_found",
  );

  if (!COMMAND_KEY.test(key)) {
    throw hidden;
  }

  const { data, error } = await sessionClient.rpc(
    "missionary_task_receipt",
    rpcArgs("missionary_task_receipt", {
      p_tenant_id: tenantId,
      p_command_id: key.toLowerCase(),
    }),
  );

  if (error) {
    throw error.code === "42501" && error.hint !== WORKER_RECORD_NOT_SET_UP_HINT
      ? hidden
      : taskFailure(error, "Unable to read the task receipt");
  }

  if (data === null) {
    throw hidden;
  }

  const receipt = receiptSchema.safeParse(data);

  if (!receipt.success) {
    throw new ApiHttpError(500, "Unable to read the task receipt");
  }

  return {
    status: receipt.data.status,
    taskId: receipt.data.task_id,
    rowVersion: receipt.data.row_version,
    task: receipt.data.task
      ? await answeredTask(sessionClient, receipt.data.task)
      : null,
  };
}
