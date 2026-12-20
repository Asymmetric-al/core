import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { dispatchWorkflowEvent } from "../../workflows/dispatch";
import { workflowDispatchEventId } from "../../workflows/ledger";

import type { RequestSessionClient } from "../../shared/request-session-client";

const retryRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    inboundEmailRowId: z.uuid(),
    kind: z.enum(["body", "attachments"]),
  }),
  z.strictObject({
    inboundEmailRowId: z.uuid(),
    kind: z.literal("routing"),
    failedDispatchRequestId: z.uuid(),
  }),
]);

const dispatchRowSchema = z.object({
  id: z.string(),
  tenant_id: z.string(),
  workflow_name: z.string(),
  subject_type: z.string(),
  subject_id: z.string(),
  idempotency_key: z.string(),
  status: z.string(),
  context: z
    .record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean(), z.null()]),
    )
    .nullable(),
});

const retryCommandPayloadSchema = z.object({
  status: z.enum([
    "retry_dispatched",
    "active_retry_in_progress",
    "not_needed",
    "not_found",
    "dead_letter",
  ]),
  claim_id: z.string().nullable().optional(),
  request: dispatchRowSchema.nullable().optional(),
  reused: z.boolean().optional(),
});

type DispatchRow = z.infer<typeof dispatchRowSchema>;

type RetryCommandPayload = z.infer<typeof retryCommandPayloadSchema>;

const finishDispatchPayloadSchema = z.object({
  outcome: z.string().optional(),
  status: z.string().optional(),
  claim_released: z.boolean().optional(),
  request: z
    .object({
      status: z.string().optional(),
    })
    .nullable()
    .optional(),
});

type FinishDispatchPayload = z.infer<typeof finishDispatchPayloadSchema>;

type InboundDispatchOutcome =
  | "dispatched"
  | "already_dispatched"
  | "queued_for_recovery"
  | "dead_letter";

const DEAD_LETTER_MESSAGE =
  "This inbound retry reached dead-letter status and requires operator intervention.";

async function finishInboundDispatch(
  sessionClient: RequestSessionClient,
  params: {
    tenantId: string;
    requestId: string | null;
    claimId: string | null;
    inboundEmailId: string;
    kind: "body" | "attachments";
    errorCode: string | null;
    errorMessage: string | null;
  },
): Promise<{ payload: FinishDispatchPayload | null; failed: boolean }> {
  const { data, error } = await sessionClient.rpc(
    "support_finish_inbound_dispatch",
    rpcArgs("support_finish_inbound_dispatch", {
      p_tenant_id: params.tenantId,
      p_request_id: params.requestId,
      p_claim_id: params.claimId,
      p_inbound_email_id: params.inboundEmailId,
      p_kind: params.kind,
      p_error_code: params.errorCode,
      p_error_message: params.errorMessage,
    }),
  );

  if (error) {
    console.warn("[support-hub] inbound_dispatch_finish_failed", {
      code: error.code ?? "unknown",
    });

    return { payload: null, failed: true };
  }

  const parsed = finishDispatchPayloadSchema.safeParse(data);

  return {
    payload: parsed.success ? parsed.data : null,
    failed: false,
  };
}

async function deliverInboundDispatch(
  sessionClient: RequestSessionClient,
  tenantId: string,
  row: DispatchRow,
  claimId: string | null,
  kind: "body" | "attachments",
): Promise<InboundDispatchOutcome> {
  if (row.status === "dead_letter") {
    if (claimId) {
      await finishInboundDispatch(sessionClient, {
        tenantId,
        requestId: null,
        claimId,
        inboundEmailId: row.subject_id,
        kind,
        errorCode: null,
        errorMessage: null,
      });
    }

    return "dead_letter";
  }

  if (row.status === "dispatched") {
    if (claimId) {
      await finishInboundDispatch(sessionClient, {
        tenantId,
        requestId: null,
        claimId,
        inboundEmailId: row.subject_id,
        kind,
        errorCode: null,
        errorMessage: null,
      });
    }

    return "already_dispatched";
  }

  let dispatched = false;
  let errorCode: string | null = null;
  let errorMessage: string | null = null;

  try {
    const result = await dispatchWorkflowEvent({
      name: row.workflow_name,
      dedupeId: workflowDispatchEventId(row.workflow_name, row.id),
      envelope: {
        tenantId: row.tenant_id,
        workflowName: row.workflow_name,
        schemaVersion: 1,
        subject: { type: row.subject_type, id: row.subject_id },
        dispatchRequestId: row.id,
        context: row.context ?? {},
      },
    });

    dispatched = result.dispatched;

    if (!dispatched) {
      errorCode = "workflow_dispatch_failed";
      errorMessage = "workflow dispatch failed";
    }
  } catch {
    dispatched = false;
    errorCode = "workflow_dispatch_failed";
    errorMessage = "workflow dispatch failed";
  }

  if (dispatched) {
    if (claimId) {
      await finishInboundDispatch(sessionClient, {
        tenantId,
        requestId: null,
        claimId,
        inboundEmailId: row.subject_id,
        kind,
        errorCode: null,
        errorMessage: null,
      });
    }

    return "dispatched";
  }

  const finished = await finishInboundDispatch(sessionClient, {
    tenantId,
    requestId: row.id,
    claimId,
    inboundEmailId: row.subject_id,
    kind,
    errorCode,
    errorMessage,
  });

  const resultingStatus =
    finished.payload?.status ?? finished.payload?.request?.status;

  if (resultingStatus === "dead_letter") {
    return "dead_letter";
  }

  if (resultingStatus === "dispatched") {
    return "already_dispatched";
  }

  return "queued_for_recovery";
}

/**
 * Staff retry for inbound email body or attachment retrieval. Authorization,
 * tenant scoping, product work claims, and workflow dispatch all run on the
 * server; the browser never calls the provider and never receives provider
 * secrets, signed URLs, raw payloads, or attachment bytes.
 */
export const POST = withOperation(
  async ({ sessionClient, auth, request }) => {
    const parsed = retryRequestSchema.safeParse(await ensureJsonBody(request));

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid retry request." },
        { status: 400 },
      );
    }

    const target = {
      p_tenant_id: auth.tenantId,
      p_inbound_email_id: parsed.data.inboundEmailRowId,
    };

    const { kind } = parsed.data;

    const { data, error } =
      kind === "routing"
        ? await sessionClient.rpc("support_retry_inbound_routing", {
            ...target,
            p_expected_dispatch_id: parsed.data.failedDispatchRequestId,
          })
        : await sessionClient.rpc("support_request_inbound_retry", {
            ...target,
            p_kind: kind,
          });

    if (error) {
      if (error.code === "P0002") {
        return NextResponse.json(
          { error: "Inbound email not found." },
          { status: 404 },
        );
      }

      if (error.code === "42501") {
        throw new ApiHttpError(403, "Forbidden");
      }

      return NextResponse.json(
        { error: "Inbound retry failed." },
        { status: 500 },
      );
    }

    if (kind === "routing") {
      const result = z
        .object({
          status: z.enum(["not_found", "not_needed", "queued_for_recovery"]),
        })
        .parse(data);

      if (result.status === "not_found") {
        return NextResponse.json(
          { error: "Inbound email not found." },
          { status: 404 },
        );
      }

      if (result.status === "queued_for_recovery") {
        return NextResponse.json(
          { status: result.status, dispatch: result.status },
          { status: 202 },
        );
      }

      return NextResponse.json({ status: result.status, dispatch: null });
    }

    const payloadResult = retryCommandPayloadSchema.safeParse(
      data ?? { status: "not_found" },
    );

    const payload: RetryCommandPayload = payloadResult.success
      ? payloadResult.data
      : { status: "not_found" };

    if (payload.status === "not_found") {
      return NextResponse.json(
        { error: "Inbound email not found." },
        { status: 404 },
      );
    }

    if (payload.status === "dead_letter") {
      return NextResponse.json(
        {
          status: "dead_letter",
          dispatch: "dead_letter",
          error: DEAD_LETTER_MESSAGE,
        },
        { status: 409 },
      );
    }

    if (payload.status !== "retry_dispatched" || !payload.request) {
      return NextResponse.json({
        status: payload.status,
        dispatch: null,
      });
    }

    const outcome = await deliverInboundDispatch(
      sessionClient,
      auth.tenantId,
      payload.request,
      payload.claim_id ?? null,
      kind,
    );

    if (outcome === "dead_letter") {
      return NextResponse.json(
        {
          status: "dead_letter",
          dispatch: "dead_letter",
          error: DEAD_LETTER_MESSAGE,
        },
        { status: 409 },
      );
    }

    return NextResponse.json({
      status: "retry_dispatched",
      dispatch: outcome,
    });
  },
  { capability: "admin.dashboard.access" },
);
