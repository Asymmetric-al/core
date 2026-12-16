import type { getAdminClient } from "@asym/database/supabase/admin";
import { rpcArgs } from "@asym/database/types";
import type { Json, JsonObject } from "@asym/database/types";
import { z } from "zod";

import { isInboundTenantActive } from "../email/inbound-tenant";
import { isRecord } from "../shared/json-coerce";

import { acquireWorkClaim, releaseWorkClaim } from "./claims";
import { dispatchWorkflowEvent } from "./dispatch";
import type { WorkflowDispatchInput, WorkflowDispatchResult } from "./dispatch";
import { envelopeInvalidMessage } from "./envelope-guard";
import {
  CONTRIBUTION_RECEIPT_RESEND_EVENT,
  EMAIL_INBOUND_PROCESS_EVENT,
  MEMBER_INVITATION_EVENT,
  workflowEventEnvelopeSchema,
} from "./events";
import type { WorkflowEventEnvelope } from "./events";

type WorkflowLedgerClient = NonNullable<
  ReturnType<typeof getAdminClient>["client"]
>;

const LEDGER_TABLE = "workflow_dispatch_requests";

const OUTCOME_COMMAND = "record_workflow_dispatch_outcome";

const DISPATCH_FAILED_CODE = "workflow_dispatch_failed";

/** Failed handoffs back off before the recovery scan retries them. */
const RETRY_BACKOFF_SECONDS = 60;

export function workflowDispatchEventId(
  workflowName: string,
  requestId: string,
): string {
  return `${workflowName}:${requestId}`;
}

export type WorkflowDispatchRequestStatus =
  | "pending"
  | "processing"
  | "dispatched"
  | "failed"
  | "dead_letter";

const workflowDispatchRequestStatusSchema = z.enum([
  "pending",
  "processing",
  "dispatched",
  "failed",
  "dead_letter",
]);

export const workflowDispatchRequestRowSchema = z.object({
  id: z.string(),
  tenant_id: z.string(),
  product_area: z.string(),
  workflow_name: z.string(),
  subject_type: z.string(),
  subject_id: z.string(),
  idempotency_key: z.string(),
  schema_version: z.number(),
  status: workflowDispatchRequestStatusSchema,
  dispatch_attempts: z.number(),
  next_attempt_at: z.string(),
  last_error_code: z.string().nullable(),
  last_error_message: z.string().nullable(),
  event_ids: z
    .array(z.string())
    .nullish()
    .transform((value) => value ?? []),
  context: z
    .record(z.string(), z.json().optional())
    .nullish()
    .transform((value): JsonObject => value ?? {}),
  dispatched_at: z.string().nullable(),
  dead_letter_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

/** Snake_case row shape stored in public.workflow_dispatch_requests. */
export interface WorkflowDispatchRequestRow {
  id: string;
  tenant_id: string;
  product_area: string;
  workflow_name: string;
  subject_type: string;
  subject_id: string;
  idempotency_key: string;
  schema_version: number;
  status: WorkflowDispatchRequestStatus;
  dispatch_attempts: number;
  next_attempt_at: string;
  last_error_code: string | null;
  last_error_message: string | null;
  event_ids: string[];
  context: JsonObject;
  dispatched_at: string | null;
  dead_letter_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface WorkflowDispatchRequest {
  id: string;
  tenantId: string;
  productArea: string;
  workflowName: string;
  subject: { type: string; id: string };
  idempotencyKey: string;
  schemaVersion: number;
  status: WorkflowDispatchRequestStatus;
  dispatchAttempts: number;
  nextAttemptAt: string;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  eventIds: string[];
  context: JsonObject;
  dispatchedAt: string | null;
  deadLetterAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function mapWorkflowDispatchRequestRow(
  row: WorkflowDispatchRequestRow,
): WorkflowDispatchRequest {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    productArea: row.product_area,
    workflowName: row.workflow_name,
    subject: { type: row.subject_type, id: row.subject_id },
    idempotencyKey: row.idempotency_key,
    schemaVersion: row.schema_version,
    status: row.status,
    dispatchAttempts: row.dispatch_attempts,
    nextAttemptAt: row.next_attempt_at,
    lastErrorCode: row.last_error_code,
    lastErrorMessage: row.last_error_message,
    eventIds: row.event_ids ?? [],
    context: row.context ?? {},
    dispatchedAt: row.dispatched_at,
    deadLetterAt: row.dead_letter_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface CreateDispatchRequestInput {
  tenantId: string;
  productArea: string;
  workflowName: string;
  subject: { type: string; id: string };
  idempotencyKey: string;
  context?: Record<string, string | number | boolean | null>;
}

export interface CreateDispatchRequestResult {
  request: WorkflowDispatchRequest;
  reused: boolean;
}

/**
 * Create the dispatch request for a product-owned idempotency key, or reuse
 * the existing one. The unique constraint on (tenant_id, idempotency_key)
 * guarantees one ledger row per product work handoff.
 */
export async function createOrReuseDispatchRequest(
  client: WorkflowLedgerClient,
  input: CreateDispatchRequestInput,
): Promise<CreateDispatchRequestResult> {
  const insertRow = {
    tenant_id: input.tenantId,
    product_area: input.productArea,
    workflow_name: input.workflowName,
    subject_type: input.subject.type,
    subject_id: input.subject.id,
    idempotency_key: input.idempotencyKey,
    schema_version: 1,
    status: "pending" as const,
    context: input.context ?? {},
  };

  const inserted = await client
    .from(LEDGER_TABLE)
    .upsert(insertRow, {
      onConflict: "tenant_id,idempotency_key",
      ignoreDuplicates: true,
    })
    .select()
    .maybeSingle();

  if (inserted.error) {
    throw new Error(
      `workflow_dispatch_request_create_failed: ${inserted.error.message}`,
    );
  }

  if (inserted.data) {
    return {
      request: mapWorkflowDispatchRequestRow(
        workflowDispatchRequestRowSchema.parse(inserted.data),
      ),
      reused: false,
    };
  }

  const existing = await client
    .from(LEDGER_TABLE)
    .select("*")
    .eq("tenant_id", input.tenantId)
    .eq("idempotency_key", input.idempotencyKey)
    .single();

  if (existing.error) {
    throw new Error(
      `workflow_dispatch_request_lookup_failed: ${existing.error.message}`,
    );
  }

  const parsedExisting = workflowDispatchRequestRowSchema.safeParse(
    existing.data,
  );

  if (!parsedExisting.success) {
    throw new Error("workflow_dispatch_request_lookup_failed: missing row");
  }

  return {
    request: mapWorkflowDispatchRequestRow(parsedExisting.data),
    reused: true,
  };
}

interface RecordOutcomeInput {
  request: WorkflowDispatchRequest;
  result: WorkflowDispatchResult;
  attemptCounted?: boolean;
}

function outcomeFailure(reason: string): Error {
  return new Error(`workflow_dispatch_request_update_failed: ${reason}`);
}

function readOutcomeAnswer(
  answer: Json | undefined,
  request: WorkflowDispatchRequest,
): WorkflowDispatchRequest {
  if (!isRecord(answer)) {
    throw outcomeFailure("unexpected answer");
  }

  if (answer.outcome === "unknown_anchor") {
    throw outcomeFailure("missing row");
  }

  const row = answer.request;

  if (!isRecord(row) || row.id !== request.id) {
    throw outcomeFailure("unexpected answer");
  }

  if (
    answer.tenant_id !== request.tenantId ||
    row.tenant_id !== request.tenantId
  ) {
    throw outcomeFailure("tenant mismatch");
  }

  const parsedRow = workflowDispatchRequestRowSchema.safeParse(row);

  if (!parsedRow.success) {
    throw outcomeFailure("unexpected answer");
  }

  return mapWorkflowDispatchRequestRow(parsedRow.data);
}

async function recordDispatchOutcome(
  client: WorkflowLedgerClient,
  { request, result, attemptCounted = false }: RecordOutcomeInput,
): Promise<WorkflowDispatchRequest> {
  const recorded = await client.rpc(
    OUTCOME_COMMAND,
    rpcArgs(OUTCOME_COMMAND, {
      p_request_id: request.id,
      p_dispatched: result.dispatched,
      p_event_ids: result.dispatched ? result.eventIds : null,
      p_error_code: result.dispatched ? null : DISPATCH_FAILED_CODE,
      p_error_message: result.dispatched ? null : result.error,
      p_retry_backoff_seconds: result.dispatched ? null : RETRY_BACKOFF_SECONDS,
      p_attempt_already_counted: attemptCounted,
    }),
  );

  if (recorded.error) {
    throw outcomeFailure(recorded.error.message);
  }

  return readOutcomeAnswer(recorded.data, request);
}

export type WorkflowDispatchOutcome =
  | "dispatched"
  | "failed"
  | "already_dispatched"
  | "pending";

export type ClaimReleaseFailure = "refused" | "not-held";

export interface RequestWorkflowDispatchResult {
  claimReleaseFailed?: ClaimReleaseFailure;
  outcome: WorkflowDispatchOutcome;
  request: WorkflowDispatchRequest;
  reused: boolean;
  error: string | null;
}

export interface RequestWorkflowDispatchDeps {
  client: WorkflowLedgerClient;
  dispatcher?: (
    input: WorkflowDispatchInput,
  ) => Promise<WorkflowDispatchResult>;
}

export interface DispatchLedgerRequestResult {
  outcome: "dispatched" | "failed";
  request: WorkflowDispatchRequest;
  error: string | null;
}

/**
 * Hand an existing ledger request to workflow orchestration and record the
 * outcome. Used for immediate handoffs and by the dispatch recovery scan;
 * the event envelope is rebuilt from the durable ledger row.
 */
export async function dispatchLedgerRequest(
  deps: RequestWorkflowDispatchDeps,
  request: WorkflowDispatchRequest,
  options?: { attemptCounted?: boolean },
): Promise<DispatchLedgerRequestResult> {
  const dispatcher = deps.dispatcher ?? dispatchWorkflowEvent;

  const envelopeCandidate: JsonObject = {
    tenantId: request.tenantId,
    workflowName: request.workflowName,
    schemaVersion: 1,
    subject: request.subject,
    dispatchRequestId: request.id,
  };

  if (
    request.workflowName !== CONTRIBUTION_RECEIPT_RESEND_EVENT &&
    Object.keys(request.context).length > 0
  ) {
    envelopeCandidate.context = request.context;
  }

  const parsedEnvelope =
    workflowEventEnvelopeSchema.safeParse(envelopeCandidate);

  if (!parsedEnvelope.success) {
    const error = envelopeInvalidMessage(parsedEnvelope.error);

    const failed = await recordDispatchOutcome(deps.client, {
      request,
      result: { dispatched: false, eventIds: [], error },
      attemptCounted: options?.attemptCounted,
    });

    return { outcome: "failed", request: failed, error };
  }

  const result = await dispatcher({
    name: request.workflowName,
    envelope: parsedEnvelope.data,
    dedupeId: workflowDispatchEventId(request.workflowName, request.id),
  });

  const updated = await recordDispatchOutcome(deps.client, {
    request,
    result,
    attemptCounted: options?.attemptCounted,
  });

  const outcome: DispatchLedgerRequestResult["outcome"] =
    updated.status === "dispatched" ? "dispatched" : "failed";

  return {
    outcome,
    request: updated,
    error: outcome === "dispatched" ? null : result.error,
  };
}

type DispatchRequestIdentity = Pick<
  CreateDispatchRequestInput,
  "productArea" | "workflowName" | "subject" | "idempotencyKey"
>;

function isInboundRequest(request: DispatchRequestIdentity): boolean {
  return (
    request.productArea === "email" &&
    request.workflowName === EMAIL_INBOUND_PROCESS_EVENT &&
    request.subject.type === "email_inbound_message"
  );
}

export function isInitialInboundKey(rowId: string, key: string): boolean {
  return (
    key.startsWith("inbound-email/") || key === `inbound-email-row/${rowId}`
  );
}

function isInitialInbound(request: DispatchRequestIdentity): boolean {
  return (
    isInboundRequest(request) &&
    isInitialInboundKey(request.subject.id, request.idempotencyKey)
  );
}

export function isInboundResumeKey(rowId: string, key: string): boolean {
  return key.startsWith(`inbound-email-resume/${rowId}/`);
}

function rereadsBeforeDispatch(request: DispatchRequestIdentity): boolean {
  return (
    isInitialInbound(request) ||
    request.workflowName === MEMBER_INVITATION_EVENT ||
    (isInboundRequest(request) &&
      isInboundResumeKey(request.subject.id, request.idempotencyKey))
  );
}

function isInboundResume(request: WorkflowDispatchRequest): boolean {
  return (
    isInboundRequest(request) &&
    isInboundResumeKey(request.subject.id, request.idempotencyKey)
  );
}

async function ownsInboundHandoff(
  client: WorkflowLedgerClient,
  request: WorkflowDispatchRequest,
): Promise<boolean> {
  if (
    isInboundResume(request) &&
    request.status === "pending" &&
    request.dispatchAttempts === 0
  ) {
    const claimed = await client
      .from("email_inbound_messages")
      .update({ initial_dispatch_request_id: request.id })
      .eq("id", request.subject.id)
      .eq("tenant_id", request.tenantId)
      .is("initial_dispatch_request_id", null)
      .select("id");

    if (claimed.error) {
      throw new Error(`inbound_dispatch_link_failed: ${claimed.error.message}`);
    }

    if ((claimed.data ?? []).length > 0) {
      return true;
    }
  }

  const current = await client
    .from("email_inbound_messages")
    .select("initial_dispatch_request_id")
    .eq("id", request.subject.id)
    .eq("tenant_id", request.tenantId)
    .maybeSingle();

  if (current.error) {
    throw new Error(`inbound_dispatch_link_failed: ${current.error.message}`);
  }

  return (
    (current.data as { initial_dispatch_request_id?: string | null } | null)
      ?.initial_dispatch_request_id === request.id
  );
}

async function retireSupersededInbound(
  client: WorkflowLedgerClient,
  request: WorkflowDispatchRequest,
): Promise<Omit<RequestWorkflowDispatchResult, "reused">> {
  const retired = await client
    .from(LEDGER_TABLE)
    .update({
      status: "dispatched",
      dispatched_at: new Date().toISOString(),
      last_error_code: isInboundResume(request)
        ? "inbound_resume_superseded"
        : "inbound_dispatch_superseded",
      last_error_message: null,
    })
    .eq("tenant_id", request.tenantId)
    .eq("id", request.id)
    .in("status", ["pending", "failed"])
    .select()
    .maybeSingle();

  if (retired.error) {
    throw new Error(
      `workflow_dispatch_request_update_failed: ${retired.error.message}`,
    );
  }

  return {
    outcome: "already_dispatched",
    request: retired.data
      ? mapWorkflowDispatchRequestRow(
          workflowDispatchRequestRowSchema.parse(retired.data),
        )
      : request,
    error: null,
  };
}

async function dispatchClaimedRequest(
  deps: RequestWorkflowDispatchDeps,
  request: WorkflowDispatchRequest,
): Promise<Omit<RequestWorkflowDispatchResult, "reused">> {
  if (rereadsBeforeDispatch(request)) {
    const { data, error } = await deps.client
      .from(LEDGER_TABLE)
      .select("*")
      .eq("tenant_id", request.tenantId)
      .eq("id", request.id)
      .single();

    if (error) {
      throw new Error(
        `workflow_dispatch_request_lookup_failed: ${error.message}`,
      );
    }

    const parsedCurrent = workflowDispatchRequestRowSchema.safeParse(data);

    if (!parsedCurrent.success) {
      throw new Error("workflow_dispatch_request_lookup_failed: missing row");
    }

    const current = mapWorkflowDispatchRequestRow(parsedCurrent.data);

    if (current.status === "dispatched") {
      return { outcome: "already_dispatched", request: current, error: null };
    }

    if (
      (current.status !== "pending" && current.status !== "failed") ||
      current.dispatchAttempts !== request.dispatchAttempts
    ) {
      return {
        outcome: "failed",
        request: current,
        error: current.lastErrorMessage,
      };
    }

    const resume = isInboundResume(current);

    if (
      resume &&
      !(await isInboundTenantActive(deps.client, current.tenantId))
    ) {
      return { outcome: "pending", request: current, error: null };
    }

    if (
      isInboundRequest(current) &&
      !(await ownsInboundHandoff(deps.client, current))
    ) {
      return await retireSupersededInbound(deps.client, current);
    }

    if (resume) {
      const started = await deps.client
        .from(LEDGER_TABLE)
        .update({ dispatch_attempts: current.dispatchAttempts + 1 })
        .eq("id", current.id)
        .eq("tenant_id", current.tenantId)
        .eq("status", current.status)
        .eq("dispatch_attempts", current.dispatchAttempts)
        .select("id")
        .maybeSingle();

      if (started.error) {
        throw new Error(
          `inbound_dispatch_attempt_failed: ${started.error.message}`,
        );
      }

      if (!started.data) {
        return { outcome: "pending", request: current, error: null };
      }

      return await dispatchLedgerRequest(
        deps,
        { ...current, dispatchAttempts: current.dispatchAttempts + 1 },
        { attemptCounted: true },
      );
    }

    return await dispatchLedgerRequest(deps, current);
  }

  return await dispatchLedgerRequest(deps, request);
}

export class HandoffAndReleaseError extends Error {
  readonly requestId: string;

  readonly release: ClaimReleaseFailure;

  constructor(
    requestId: string,
    cause: unknown,
    release: ClaimReleaseFailure = "refused",
  ) {
    super("workflow_handoff_and_claim_release_failed", { cause });
    this.name = "HandoffAndReleaseError";
    this.requestId = requestId;
    this.release = release;
  }
}

async function releaseHeldClaim(
  client: WorkflowLedgerClient,
  tenantId: string,
  claimId: string,
): Promise<ClaimReleaseFailure | undefined> {
  try {
    return (await releaseWorkClaim(client, { tenantId, claimId }))
      ? undefined
      : "not-held";
  } catch {
    return "refused";
  }
}

export async function dispatchWithWorkClaim(
  deps: RequestWorkflowDispatchDeps,
  request: WorkflowDispatchRequest,
  claimedBy: string,
  nextResumeKey?: string,
): Promise<RequestWorkflowDispatchResult> {
  const claim = await acquireWorkClaim(deps.client, {
    tenantId: request.tenantId,
    subject: request.subject,
    claimedBy,
  });

  if (!claim.acquired || !claim.claimId) {
    return { outcome: "pending", request, reused: true, error: null };
  }

  let result: RequestWorkflowDispatchResult | undefined;
  let handoffError: unknown;
  let release: ClaimReleaseFailure | undefined;
  let requestId = request.id;

  try {
    const prepared = nextResumeKey
      ? await createOrReuseDispatchRequest(deps.client, {
          tenantId: request.tenantId,
          productArea: request.productArea,
          workflowName: request.workflowName,
          subject: request.subject,
          idempotencyKey: nextResumeKey,
        })
      : { request, reused: true };

    requestId = prepared.request.id;
    result = {
      ...(await dispatchClaimedRequest(deps, prepared.request)),
      reused: prepared.reused,
    };
  } catch (error) {
    handoffError = error;
  } finally {
    release = await releaseHeldClaim(
      deps.client,
      request.tenantId,
      claim.claimId,
    );

    if (release) {
      console.warn("[workflows] dispatch_claim_release_failed", { requestId });
    }
  }

  if (!result) {
    if (release) {
      throw new HandoffAndReleaseError(requestId, handoffError, release);
    }

    throw handoffError;
  }

  return release ? { ...result, claimReleaseFailed: release } : result;
}

/**
 * The stable dispatch ledger interface: create or reuse the product-owned
 * dispatch request, attempt the immediate workflow handoff, and record the
 * outcome durably. A failed handoff stays recoverable by the dispatch
 * recovery scan; an already dispatched request is never re-sent. Sensitive
 * context is rejected before it can be persisted to the ledger.
 */
export async function requestWorkflowDispatch(
  deps: RequestWorkflowDispatchDeps,
  input: CreateDispatchRequestInput,
): Promise<RequestWorkflowDispatchResult> {
  const candidate: WorkflowEventEnvelope = {
    tenantId: input.tenantId,
    workflowName: input.workflowName,
    schemaVersion: 1,
    subject: input.subject,
  };

  if (input.context) {
    candidate.context = input.context;
  }

  const parsedCandidate = workflowEventEnvelopeSchema.safeParse(candidate);

  if (!parsedCandidate.success) {
    const error = envelopeInvalidMessage(parsedCandidate.error);

    // Record the attempted handoff durably, but never persist the
    // rejected context payload.
    const { request, reused } = await createOrReuseDispatchRequest(
      deps.client,
      { ...input, context: {} },
    );

    if (request.status === "dispatched") {
      return { outcome: "already_dispatched", request, reused, error: null };
    }

    const failed = await recordDispatchOutcome(deps.client, {
      request,
      result: { dispatched: false, eventIds: [], error },
    });

    return { outcome: "failed", request: failed, reused, error };
  }

  const { request, reused } = await createOrReuseDispatchRequest(
    deps.client,
    input,
  );

  if (request.status === "dispatched") {
    return { outcome: "already_dispatched", request, reused, error: null };
  }

  const result = isInitialInbound(request)
    ? await dispatchWithWorkClaim(deps, request, "inbound-email-dispatch")
    : await dispatchLedgerRequest(deps, request);

  return { ...result, reused };
}
