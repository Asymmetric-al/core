import { type AuthenticatedContext } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { dispatchWorkflowEvent } from "../../workflows/dispatch";

import type { RequestSessionClient } from "../../shared/request-session-client";

const retryRequestSchema = z
  .object({
    inboundEmailRowId: z.string().uuid(),
    kind: z.enum(["body", "attachments"]),
  })
  .strict();

interface DispatchRow {
  id: string;
  tenant_id: string;
  workflow_name: string;
  subject_type: string;
  subject_id: string;
  idempotency_key: string;
  status: string;
  context: Record<string, string | number | boolean | null> | null;
}

interface RetryCommandPayload {
  status:
    | "retry_dispatched"
    | "active_retry_in_progress"
    | "not_needed"
    | "not_found";
  claim_id?: string | null;
  request?: DispatchRow | null;
  reused?: boolean;
}

async function deliverInboundDispatch(
  sessionClient: RequestSessionClient,
  tenantId: string,
  row: DispatchRow,
  claimId: string | null,
): Promise<"dispatched" | "already_dispatched" | "queued_for_recovery"> {
  if (row.status === "dispatched") {
    if (claimId) {
      await sessionClient.rpc("support_finish_inbound_dispatch", {
        p_tenant_id: tenantId,
        p_request_id: null,
        p_claim_id: claimId,
        p_dispatched: true,
        p_event_ids: [],
        p_error_code: null,
        p_error_message: null,
      });
    }
    return "already_dispatched";
  }

  let dispatched = false;
  let eventIds: string[] = [];
  let errorCode: string | null = null;
  let errorMessage: string | null = null;
  try {
    const result = await dispatchWorkflowEvent({
      name: row.workflow_name,
      dedupeId: `${row.tenant_id}:${row.idempotency_key}`,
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
    eventIds = result.eventIds;
    if (!dispatched) {
      errorCode = "workflow_dispatch_failed";
      errorMessage = "workflow dispatch failed";
    }
  } catch {
    dispatched = false;
    errorCode = "workflow_dispatch_failed";
    errorMessage = "workflow dispatch failed";
  } finally {
    await sessionClient.rpc("support_finish_inbound_dispatch", {
      p_tenant_id: tenantId,
      p_request_id: row.id,
      p_claim_id: claimId,
      p_dispatched: dispatched,
      p_event_ids: eventIds,
      p_error_code: errorCode,
      p_error_message: errorMessage,
    });
  }

  return dispatched ? "dispatched" : "queued_for_recovery";
}

/**
 * Staff retry for inbound email body or attachment retrieval. Authorization,
 * tenant scoping, product work claims, and workflow dispatch all run on the
 * server; the browser never calls the provider and never receives provider
 * secrets, signed URLs, raw payloads, or attachment bytes.
 */
export const POST = withOperation(
  async ({ sessionClient, auth, request }) => {
    const ctx = auth as AuthenticatedContext;

    const parsed = retryRequestSchema.safeParse(await ensureJsonBody(request));
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid retry request." },
        { status: 400 },
      );
    }

    const { data, error } = await sessionClient.rpc(
      "support_request_inbound_retry",
      {
        p_tenant_id: ctx.tenantId,
        p_inbound_email_id: parsed.data.inboundEmailRowId,
        p_kind: parsed.data.kind,
      },
    );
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

    const payload = (data ?? { status: "not_found" }) as RetryCommandPayload;
    if (payload.status === "not_found") {
      return NextResponse.json(
        { error: "Inbound email not found." },
        { status: 404 },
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
      ctx.tenantId,
      payload.request,
      payload.claim_id ?? null,
    );

    return NextResponse.json({
      status: "retry_dispatched",
      dispatch: outcome,
    });
  },
  { capability: "admin.dashboard.access" },
);
