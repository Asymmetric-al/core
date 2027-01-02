import { NextResponse } from "next/server";
import { z } from "zod";

import { withOperatorOperation } from "../../shared/with-operator-operation";
import type {
  OperatorOperationContext,
  OperatorRouteContext,
} from "../../shared/with-operator-operation";
import { openTenantExportStorage } from "../../storage/media-store";

import { offboardingExportSchema, startedExportSchema } from "./contract";
import {
  commandAnswer,
  OffboardingCommandError,
  runOffboardingStep,
} from "./run-step";

const reason = z.string().trim().min(1).max(500);

const startBodySchema = z.object({
  tenantId: z.guid(),
  recipientUserId: z.guid(),
  reason,
  idempotencyKey: z.string().trim().min(1).max(200),
});

const resumeBodySchema = z.object({ reason });

const REFUSALS = new Map([
  ["TENANT_NOT_CLOSED", "Only a closed organization can be exported."],
  ["REQUEST_KEY_REUSED", "This request key started a different export."],
  [
    "EXPORT_IN_PROGRESS",
    "An export of this organization is not finished. Continue that one.",
  ],
  ["EXPORT_NOT_PAUSED", "Only a paused export can be resumed."],
  [
    "STEPS_UNFINISHED",
    "Another step of this export is not finished. Continue the export.",
  ],
  ["STEP_RECLAIMED", "Another run took over this step. Continue the export."],
]);

class InvalidRequestError extends Error {
  override name = "InvalidRequestError";
}

function refusal(
  status: number,
  code: string,
  error: string,
  requestId: string,
) {
  return NextResponse.json({ error, code, requestId }, { status });
}

function commandRefusal(
  { code, hint }: OffboardingCommandError,
  requestId: string,
): NextResponse | null {
  const conflict = code === "55000" ? REFUSALS.get(hint ?? "") : undefined;

  if (hint && conflict) {
    return refusal(409, hint, conflict, requestId);
  }

  switch (code ?? "") {
    case "42501": {
      return refusal(
        403,
        "FORBIDDEN",
        "Platform operator permission denied.",
        requestId,
      );
    }

    case "P0002": {
      return refusal(
        404,
        "NOT_FOUND",
        "No such organization or export.",
        requestId,
      );
    }

    case "22023": {
      return hint === "RECIPIENT_NOT_TENANT_ADMIN"
        ? refusal(
            422,
            hint,
            "The recipient was not an administrator of this organization when it closed.",
            requestId,
          )
        : refusal(400, "INVALID_INPUT", "Invalid export request.", requestId);
    }

    default: {
      return null;
    }
  }
}

function offboardingOperation(
  handler: (
    context: OperatorOperationContext,
    routeContext?: OperatorRouteContext,
  ) => Promise<NextResponse>,
) {
  return withOperatorOperation(async (context, routeContext) => {
    try {
      return await handler(context, routeContext);
    } catch (error) {
      if (error instanceof InvalidRequestError) {
        return refusal(400, "INVALID_INPUT", error.message, context.requestId);
      }

      const refused =
        error instanceof OffboardingCommandError
          ? commandRefusal(error, context.requestId)
          : null;

      if (refused) {
        return refused;
      }

      throw error;
    }
  });
}

async function readBody<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
): Promise<z.infer<Schema>> {
  const body: unknown = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);

  if (!parsed.success) {
    throw new InvalidRequestError("The export request is not complete.");
  }

  return parsed.data;
}

async function readExportId(routeContext?: OperatorRouteContext) {
  const params = await routeContext?.params;
  const parsed = z.guid().safeParse(params?.exportId);

  if (!parsed.success) {
    throw new InvalidRequestError("A valid export ID is required.");
  }

  return parsed.data;
}

export const startOffboardingExport = offboardingOperation(
  async ({ request, sessionClient }) => {
    const body = await readBody(request, startBodySchema);

    const { created, ...started } = commandAnswer(
      await sessionClient.rpc("start_tenant_offboarding_export", {
        p_tenant_id: body.tenantId,
        p_recipient_user_id: body.recipientUserId,
        p_reason: body.reason,
        p_idempotency_key: body.idempotencyKey,
      }),
      startedExportSchema,
    );

    return NextResponse.json(started, { status: created ? 201 : 200 });
  },
);

export const listOffboardingExports = offboardingOperation(
  async ({ request, sessionClient }) => {
    const tenantId = z
      .guid()
      .safeParse(new URL(request.url).searchParams.get("tenantId"));

    if (!tenantId.success) {
      throw new InvalidRequestError("A valid tenantId is required.");
    }

    const exports = commandAnswer(
      await sessionClient.rpc("list_tenant_offboarding_exports", {
        p_tenant_id: tenantId.data,
      }),
      z.array(offboardingExportSchema),
    );

    return NextResponse.json({ exports });
  },
);

export const resumeOffboardingExport = offboardingOperation(
  async ({ request, sessionClient }, routeContext) => {
    const exportId = await readExportId(routeContext);
    const body = await readBody(request, resumeBodySchema);

    const resumed = commandAnswer(
      await sessionClient.rpc("resume_tenant_offboarding_export", {
        p_export_id: exportId,
        p_reason: body.reason,
      }),
      offboardingExportSchema,
    );

    return NextResponse.json(resumed);
  },
);

export function createOffboardingStepRoute(
  openStorage: typeof openTenantExportStorage,
  maxPartBytes?: number,
) {
  return offboardingOperation(async ({ sessionClient }, routeContext) => {
    const exportId = await readExportId(routeContext);

    const outcome = await runOffboardingStep({
      client: sessionClient,
      storage: await openStorage(sessionClient),
      exportId,
      maxPartBytes,
    });

    return NextResponse.json(outcome);
  });
}

export const runNextOffboardingStep = createOffboardingStepRoute(
  openTenantExportStorage,
);
