import {
  routeInboundToSupportHub,
  runWithInboundWorkerClient,
  type InboundRouterResult,
} from "../../admin/support-hub/inbound-router";
import { isInboundTenantActive } from "../../email/inbound-tenant";
import { getHeaderValue } from "../../email/webhooks/resend";
import { acquireWorkClaim, releaseWorkClaim } from "../claims";
import { EMAIL_INBOUND_PROCESS_EVENT } from "../events";
import {
  ensureRoutingReview,
  resolveInboundRouteDecision,
  type InboundRouteDecision,
} from "./inbound-routing";
import {
  isInboundResumeKey,
  isInitialInboundKey,
  requestWorkflowDispatch,
  type CreateDispatchRequestInput,
  type RequestWorkflowDispatchDeps,
  type RequestWorkflowDispatchResult,
} from "../ledger";

import type { getAdminClient } from "@asym/database/supabase/admin";

type InboundWorkflowClient = NonNullable<
  ReturnType<typeof getAdminClient>["client"]
>;

const INBOUND_TABLE = "email_inbound_messages";

export interface InboundEmailRow {
  id: string;
  tenant_id: string;
  resend_email_id: string;
  received_via_connection: boolean;
  from_email: string;
  subject: string | null;
  to_recipients: string[];
  cc_recipients: string[];
  bcc_recipients: string[];
  received_at: string | null;
  parsed_text: string | null;
  parsed_html: string | null;
  message_id_header: string | null;
  in_reply_to_header: string | null;
  references_headers: string[];
  attachment_count: number | null;
  body_retrieval_status: string;
  body_retrieval_attempts: number;
  attachment_retrieval_status: string;
  attachment_retrieval_attempts: number;
  attachments_retrieved_at: string | null;
  conversation_id: string | null;
  support_message_id: string | null;
}

const INBOUND_COLUMNS =
  "id, tenant_id, resend_email_id, received_via_connection, from_email, subject, to_recipients, cc_recipients, bcc_recipients, received_at, parsed_text, parsed_html, message_id_header, in_reply_to_header, references_headers, attachment_count, body_retrieval_status, body_retrieval_attempts, attachment_retrieval_status, attachment_retrieval_attempts, attachments_retrieved_at, conversation_id, support_message_id";

type InboundRun = {
  tenantId: string;
  inboundEmailRowId: string;
  dispatchRequestId?: string;
};

export async function holdInboundForInactiveTenant(
  client: InboundWorkflowClient,
  input: InboundRun,
): Promise<boolean> {
  if (await isInboundTenantActive(client, input.tenantId)) return false;
  if (!input.dispatchRequestId) return true;
  const { error } = await client.rpc("inbound_email_release_dispatch", {
    p_expected_tenant_id: input.tenantId,
    p_inbound_email_id: input.inboundEmailRowId,
    p_dispatch_request_id: input.dispatchRequestId,
  });
  if (error) throw new Error(`inbound_email_hold_failed: ${error.message}`);
  return true;
}

export async function claimInboundRun(
  client: InboundWorkflowClient,
  input: {
    tenantId: string;
    inboundEmailRowId: string;
    dispatchRequestId?: string;
  },
): Promise<boolean> {
  if (!input.dispatchRequestId) return true;
  const request = await client
    .from("workflow_dispatch_requests")
    .select("idempotency_key")
    .eq("tenant_id", input.tenantId)
    .eq("id", input.dispatchRequestId)
    .maybeSingle();
  if (request.error)
    throw new Error(`inbound_email_run_claim_failed: ${request.error.message}`);
  const key = (request.data as { idempotency_key?: string } | null)
    ?.idempotency_key;
  if (
    !key ||
    !(
      isInboundResumeKey(input.inboundEmailRowId, key) ||
      isInitialInboundKey(input.inboundEmailRowId, key)
    )
  )
    return true;
  const current = await client
    .from(INBOUND_TABLE)
    .select("initial_dispatch_request_id")
    .eq("id", input.inboundEmailRowId)
    .eq("tenant_id", input.tenantId)
    .maybeSingle();
  if (current.error)
    throw new Error(`inbound_email_run_claim_failed: ${current.error.message}`);
  return (
    (current.data as { initial_dispatch_request_id?: string | null } | null)
      ?.initial_dispatch_request_id === input.dispatchRequestId
  );
}

export async function loadInboundEmailForWorkflow(
  client: InboundWorkflowClient,
  input: InboundRun,
): Promise<InboundEmailRow> {
  const { data, error } = await client
    .from(INBOUND_TABLE)
    .select(INBOUND_COLUMNS)
    .eq("id", input.inboundEmailRowId)
    .eq("tenant_id", input.tenantId)
    .maybeSingle();

  if (error) {
    throw new Error(`inbound_email_load_failed: ${error.message}`);
  }

  if (!data) {
    throw new Error("inbound_email_not_found");
  }

  const row = data as unknown as InboundEmailRow;

  if (row.tenant_id !== input.tenantId) {
    // Tenant isolation: a workflow event may never operate on another
    // tenant's inbound email.
    throw new Error("inbound_email_tenant_mismatch");
  }

  return row;
}

export interface InboundProviderClient {
  fetchReceivedEmail: (
    apiKey: string,
    emailId: string,
  ) => Promise<{
    success: boolean;
    error?: string | null;
    data?: {
      text?: string | null;
      html?: string | null;
      headers?: unknown;
    } | null;
  }>;
  fetchAttachments: (
    apiKey: string,
    emailId: string,
  ) => Promise<{
    success: boolean;
    error?: string | null;
    data?: unknown[] | null;
  }>;
  apiKey: string | undefined;
  tenantKey?: (tenantId: string) => Promise<string>;
}

async function inboundKey(
  provider: InboundProviderClient,
  row: InboundEmailRow,
) {
  if (row.received_via_connection) {
    if (!provider.tenantKey)
      throw new Error("inbound_email_connection_unavailable");
    return provider.tenantKey(row.tenant_id);
  }
  if (!provider.apiKey) throw new Error("inbound_email_provider_unconfigured");
  return provider.apiKey;
}

export interface RetrieveInboundBodyResult {
  status: "available" | "already_available" | "held";
  attempts: number;
}

type ProviderAnswer<T> = {
  success: boolean;
  error?: string | null;
  data?: T | null;
};

function providerFailure(error: unknown) {
  return {
    success: false,
    error: error instanceof Error ? error.message : "provider call failed",
    data: null,
  };
}

async function callProviderWhileActive<T>(
  client: InboundWorkflowClient,
  provider: InboundProviderClient,
  row: InboundEmailRow,
  input: InboundRun,
  call: (key: string) => Promise<ProviderAnswer<T>>,
): Promise<ProviderAnswer<T> | "held"> {
  let key: string;
  try {
    key = await inboundKey(provider, row);
  } catch (error) {
    const code =
      error instanceof Error && ALLOWED_PROVIDER_ERROR_CODES.has(error.message)
        ? error.message
        : row.received_via_connection
          ? "inbound_email_connection_unavailable"
          : "inbound_email_provider_unconfigured";
    return { success: false, error: code, data: null };
  }
  if (await holdInboundForInactiveTenant(client, input)) return "held";
  try {
    return await call(key);
  } catch (error) {
    return providerFailure(error);
  }
}

const ALLOWED_PROVIDER_ERROR_CODES = new Set([
  "inbound_email_connection_unavailable",
  "inbound_email_provider_unconfigured",
  "inbound_body_provider_error",
  "inbound_attachments_provider_error",
]);

function classifyProviderErrorCode(
  raw: string | null | undefined,
  fallback:
    "inbound_body_provider_error" | "inbound_attachments_provider_error",
): string {
  const trimmed = (raw ?? "").trim();
  return ALLOWED_PROVIDER_ERROR_CODES.has(trimmed) ? trimmed : fallback;
}

/**
 * Inbound body retrieval: the durable workflow step that loads the received
 * email body from the provider. Until it succeeds the placeholder stays
 * pending and must never become an empty Support Hub message. Retryable
 * failures throw so the workflow step retries; exhaustion is recorded by the
 * workflow failure handler.
 */
export async function retrieveInboundBody(
  client: InboundWorkflowClient,
  provider: InboundProviderClient,
  input: InboundRun,
): Promise<RetrieveInboundBodyResult> {
  const row = await loadInboundEmailForWorkflow(client, input);

  if (row.body_retrieval_status === "available") {
    return {
      status: "already_available",
      attempts: row.body_retrieval_attempts,
    };
  }

  const attempts = row.body_retrieval_attempts + 1;

  const received = await callProviderWhileActive(
    client,
    provider,
    row,
    input,
    (key) => provider.fetchReceivedEmail(key, row.resend_email_id),
  );
  if (received === "held")
    return { status: "held", attempts: row.body_retrieval_attempts };

  if (!received.success || !received.data) {
    const errorCode = classifyProviderErrorCode(
      received.error,
      "inbound_body_provider_error",
    );
    await client.rpc("inbound_email_record_body", {
      p_expected_tenant_id: row.tenant_id,
      p_inbound_email_id: row.id,
      p_status: "attempt_failed",
      p_attempts: attempts,
      p_parsed_text: null,
      p_parsed_html: null,
      p_message_id_header: null,
      p_in_reply_to_header: null,
      p_references_headers: null,
      p_error: errorCode,
    });

    throw new Error(`inbound_body_retrieval_failed: ${errorCode}`);
  }

  const parsedText = received.data.text?.trim() ?? "";
  const parsedHtml = received.data.html?.trim() ?? null;

  if (!parsedText && !parsedHtml) {
    await client.rpc("inbound_email_record_body", {
      p_expected_tenant_id: row.tenant_id,
      p_inbound_email_id: row.id,
      p_status: "attempt_failed",
      p_attempts: attempts,
      p_parsed_text: null,
      p_parsed_html: null,
      p_message_id_header: null,
      p_in_reply_to_header: null,
      p_references_headers: null,
      p_error: "provider returned empty body",
    });

    throw new Error(
      "inbound_body_retrieval_failed: provider returned empty body",
    );
  }

  const headers = received.data.headers ?? null;
  const messageIdHeader =
    getHeaderValue(headers, ["message-id", "message_id"]) ??
    row.message_id_header;
  const inReplyToHeader =
    getHeaderValue(headers, ["in-reply-to", "in_reply_to"]) ??
    row.in_reply_to_header;
  const referencesHeader = getHeaderValue(headers, ["references"]);
  const referencesHeaders = referencesHeader
    ? referencesHeader.split(/\s+/).filter(Boolean)
    : row.references_headers;

  const updated = await client.rpc("inbound_email_record_body", {
    p_expected_tenant_id: row.tenant_id,
    p_inbound_email_id: row.id,
    p_status: "available",
    p_attempts: attempts,
    p_parsed_text: parsedText,
    p_parsed_html: parsedHtml,
    p_message_id_header: messageIdHeader,
    p_in_reply_to_header: inReplyToHeader,
    p_references_headers: referencesHeaders,
    p_error: null,
  });

  if (updated.error) {
    throw new Error(`inbound_body_persist_failed: ${updated.error.message}`);
  }

  return { status: "available", attempts };
}

export interface ListInboundAttachmentsResult {
  status: "available" | "none" | "failed" | "already_available" | "held";
  count: number;
}

/**
 * Attachment metadata listing. Attachment failures are visible and retryable
 * but never block the support conversation after the body is available, so
 * this step records failures instead of throwing.
 */
export async function listInboundAttachments(
  client: InboundWorkflowClient,
  provider: InboundProviderClient,
  input: InboundRun,
): Promise<ListInboundAttachmentsResult> {
  const row = await loadInboundEmailForWorkflow(client, input);

  if (
    row.attachment_retrieval_status === "available" ||
    (row.attachment_retrieval_status === "none" && row.attachments_retrieved_at)
  ) {
    return { status: "already_available", count: row.attachment_count ?? 0 };
  }

  const attempts = row.attachment_retrieval_attempts + 1;

  const listed = await callProviderWhileActive(
    client,
    provider,
    row,
    input,
    (key) => provider.fetchAttachments(key, row.resend_email_id),
  );
  if (listed === "held")
    return { status: "held", count: row.attachment_count ?? 0 };

  if (!listed.success || !listed.data) {
    const errorCode = classifyProviderErrorCode(
      listed.error,
      "inbound_attachments_provider_error",
    );
    await client.rpc("inbound_email_record_attachments", {
      p_expected_tenant_id: row.tenant_id,
      p_inbound_email_id: row.id,
      p_status: "failed",
      p_attempts: attempts,
      p_count: null,
      p_error: errorCode,
    });

    return { status: "failed", count: row.attachment_count ?? 0 };
  }

  const count = listed.data.length;

  await client.rpc("inbound_email_record_attachments", {
    p_expected_tenant_id: row.tenant_id,
    p_inbound_email_id: row.id,
    p_status: count > 0 ? "available" : "none",
    p_attempts: attempts,
    p_count: count,
    p_error: null,
  });

  return { status: count > 0 ? "available" : "none", count };
}

export interface RouteReadyInboundEmailResult {
  status:
    | "routed"
    | "already_routed"
    | "skipped"
    | "skipped_no_body"
    | "review_pending"
    | "held";
  conversationId: string | null;
  messageId: string | null;
  reason: string;
}

/**
 * Support Hub routing for a ready inbound email. Support message readiness
 * requires the body: placeholders never become empty support messages, and a
 * fresh read prevents duplicate routing on replay or concurrent runs. Known
 * routes (thread replies, inbox addresses, saved routes, approved domain
 * defaults) route automatically; unknown or ambiguous safe routes hold for
 * tenant routing review.
 */
export async function routeReadyInboundEmail(
  client: InboundWorkflowClient,
  input: InboundRun,
  route: (
    envelope: Parameters<typeof routeInboundToSupportHub>[0],
  ) => Promise<InboundRouterResult> = routeInboundToSupportHub,
  resolveDecision: (
    decisionClient: InboundWorkflowClient,
    row: InboundEmailRow,
  ) => Promise<InboundRouteDecision> = resolveInboundRouteDecision,
  getWorkerClient?: () => InboundWorkflowClient,
): Promise<RouteReadyInboundEmailResult> {
  const row = await loadInboundEmailForWorkflow(client, input);

  if (row.support_message_id) {
    return {
      status: "already_routed",
      conversationId: row.conversation_id,
      messageId: row.support_message_id,
      reason: "inbound email already has a Support Hub message.",
    };
  }

  // Recovery lookup: a previous run may have inserted the support message but
  // lost the bridge write. Backfill the link instead of routing a duplicate.
  // limit(1) instead of maybeSingle: if duplicates already exist, recover to
  // the first message rather than erroring on every re-dispatch.
  const existingMessage = await client
    .from("support_messages")
    .select("id, conversation_id")
    .eq("tenant_id", row.tenant_id)
    .eq("inbound_email_id", row.id)
    .limit(1);

  if (existingMessage.error) {
    // A failed lookup must not be treated as "not routed yet" — that would
    // mint a duplicate support message. Throw so the step retries.
    throw new Error(
      `inbound_recovery_lookup_failed: ${existingMessage.error.message}`,
    );
  }

  const existingRow = existingMessage.data?.[0];

  if (existingRow?.id) {
    const recoveredConversationId = existingRow.conversation_id
      ? String(existingRow.conversation_id)
      : null;
    const recoveredMessageId = String(existingRow.id);

    const recovered = await client.rpc("inbound_email_link_support_message", {
      p_expected_tenant_id: row.tenant_id,
      p_inbound_email_id: row.id,
      p_conversation_id: recoveredConversationId,
      p_support_message_id: recoveredMessageId,
    });

    if (recovered.error) {
      throw new Error(
        `inbound_bridge_persist_failed: ${recovered.error.message}`,
      );
    }

    return {
      status: "already_routed",
      conversationId: recoveredConversationId,
      messageId: recoveredMessageId,
      reason: "recovered existing Support Hub message link.",
    };
  }

  if (row.body_retrieval_status !== "available") {
    return {
      status: "skipped_no_body",
      conversationId: null,
      messageId: null,
      reason:
        "Support Hub routing requires the received email body; the placeholder stays pending.",
    };
  }

  if (!row.parsed_text?.trim() && !row.parsed_html?.trim()) {
    return {
      status: "skipped_no_body",
      conversationId: null,
      messageId: null,
      reason:
        "Support Hub routing requires non-empty email content; empty placeholders are not routed.",
    };
  }

  const decision = await resolveDecision(client, row);
  const held = {
    status: "held" as const,
    conversationId: null,
    messageId: null,
    reason: "The organization is not active; the message waits.",
  };
  if (await holdInboundForInactiveTenant(client, input)) return held;

  if (decision.kind === "review") {
    await ensureRoutingReview(client, row, decision);

    return {
      status: "review_pending",
      conversationId: null,
      messageId: null,
      reason:
        decision.reason === "ambiguous"
          ? "Multiple safe routes matched; held for tenant routing review."
          : "No known safe route matched; held for tenant routing review.",
    };
  }

  let routing: InboundRouterResult;
  try {
    routing = await runWithInboundWorkerClient(
      getWorkerClient ?? (() => client),
      () =>
        route({
          tenantId: row.tenant_id,
          resendEmailId: row.resend_email_id,
          inboundEmailRowId: row.id,
          inboxId: decision.inboxId,
          fromAddress: row.from_email,
          fromName: null,
          toAddresses: row.to_recipients,
          ccAddresses: row.cc_recipients,
          bccAddresses: row.bcc_recipients,
          subject: row.subject,
          messageIdHeader: row.message_id_header,
          inReplyToHeader: row.in_reply_to_header,
          referencesHeaders: row.references_headers,
          bodyText: row.parsed_text ?? "",
          bodyHtml: row.parsed_html,
          receivedAt: row.received_at ?? new Date().toISOString(),
        }),
    );
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "inbound_tenant_inactive" &&
      (await holdInboundForInactiveTenant(client, input))
    )
      return held;
    throw error;
  }

  if (
    routing.status === "routed" &&
    routing.conversationId &&
    routing.messageId
  ) {
    const bridge = await client.rpc("inbound_email_link_support_message", {
      p_expected_tenant_id: row.tenant_id,
      p_inbound_email_id: row.id,
      p_conversation_id: routing.conversationId,
      p_support_message_id: routing.messageId,
    });

    if (bridge.error) {
      // Throwing makes the step retry; the recovery lookup above then finds
      // the inserted message and backfills the bridge instead of re-routing.
      throw new Error(`inbound_bridge_persist_failed: ${bridge.error.message}`);
    }

    return {
      status: "routed",
      conversationId: routing.conversationId,
      messageId: routing.messageId,
      reason: routing.reason,
    };
  }

  return {
    status: "skipped",
    conversationId: null,
    messageId: null,
    reason: routing.reason,
  };
}

/**
 * Body retrieval exhaustion: automatic attempts stopped without success. The
 * placeholder stays visible for audit and authorized staff retry; it still
 * must not become an empty Support Hub message.
 */
export async function markInboundBodyRetrievalFailed(
  client: InboundWorkflowClient,
  input: { tenantId: string; inboundEmailRowId: string },
): Promise<void> {
  await client.rpc("inbound_email_record_body", {
    p_expected_tenant_id: input.tenantId,
    p_inbound_email_id: input.inboundEmailRowId,
    p_status: "failed",
    p_attempts: null,
    p_parsed_text: null,
    p_parsed_html: null,
    p_message_id_header: null,
    p_in_reply_to_header: null,
    p_references_headers: null,
    p_error: null,
  });
}

export async function recordInboundProcessingFailure(
  client: InboundWorkflowClient,
  input: {
    tenantId?: string;
    inboundEmailRowId: string;
    dispatchRequestId?: string;
  },
  errorMessage: string | undefined,
): Promise<void> {
  if (!input.tenantId) {
    console.error("[workflows] inbound_processing_failure_missing_tenant");
    return;
  }
  if (
    [
      "inbound_tenant_status_failed",
      "inbound_email_run_claim_failed",
      "inbound_email_hold_failed",
    ].some((code) => errorMessage?.split(":")[0] === code)
  ) {
    if (!input.dispatchRequestId) return;
    const { error } = await client.rpc("inbound_email_release_dispatch", {
      p_expected_tenant_id: input.tenantId,
      p_inbound_email_id: input.inboundEmailRowId,
      p_dispatch_request_id: input.dispatchRequestId,
    });
    if (error)
      throw new Error(`inbound_email_release_failed: ${error.message}`);
    return;
  }
  await markInboundBodyRetrievalFailed(client, {
    tenantId: input.tenantId,
    inboundEmailRowId: input.inboundEmailRowId,
  });
}

export type InboundRetryKind = "body" | "attachments";

export interface InboundRetryDispatchResult {
  status: "retry_dispatched" | "active_retry_in_progress" | "not_needed";
  dispatch: RequestWorkflowDispatchResult["outcome"] | null;
}

export interface InboundRetryDeps {
  client: InboundWorkflowClient;
  requestDispatch?: (
    deps: RequestWorkflowDispatchDeps,
    input: CreateDispatchRequestInput,
  ) => Promise<RequestWorkflowDispatchResult>;
}

/**
 * Staff-requested retry for inbound body or attachment retrieval. The retry
 * runs through product authorization (caller), a product work claim (one
 * active retry per item), and workflow dispatch. Staff never reach the
 * provider directly and never receive provider internals back.
 */
export async function requestInboundEmailRetryDispatch(
  deps: InboundRetryDeps,
  input: {
    tenantId: string;
    inboundEmailRowId: string;
    kind: InboundRetryKind;
    requestedBy: string;
  },
): Promise<InboundRetryDispatchResult> {
  const row = await loadInboundEmailForWorkflow(deps.client, {
    tenantId: input.tenantId,
    inboundEmailRowId: input.inboundEmailRowId,
  });

  if (input.kind === "body" && row.body_retrieval_status === "available") {
    return { status: "not_needed", dispatch: null };
  }

  if (
    input.kind === "attachments" &&
    row.attachment_retrieval_status === "available"
  ) {
    return { status: "not_needed", dispatch: null };
  }

  const claim = await acquireWorkClaim(deps.client, {
    tenantId: input.tenantId,
    subject: {
      type: `inbound_email_${input.kind}_retry`,
      id: row.id,
    },
    claimedBy: `staff-retry:${input.requestedBy}`,
  });

  if (!claim.acquired || !claim.claimId) {
    // Active retry reuse: repeated clicks see the in-progress attempt
    // instead of creating duplicate provider work.
    return { status: "active_retry_in_progress", dispatch: null };
  }

  try {
    const attempts =
      input.kind === "body"
        ? row.body_retrieval_attempts
        : row.attachment_retrieval_attempts;

    const requestDispatch = deps.requestDispatch ?? requestWorkflowDispatch;
    const dispatch = await requestDispatch(
      { client: deps.client },
      {
        tenantId: input.tenantId,
        productArea: "email",
        workflowName: EMAIL_INBOUND_PROCESS_EVENT,
        subject: { type: "email_inbound_message", id: row.id },
        idempotencyKey: `inbound-email-retry/${row.id}/${input.kind}/attempt-${attempts}`,
        context: { retryKind: input.kind, requestedBy: input.requestedBy },
      },
    );

    // Flip the visible status only after the handoff is durably recorded:
    // if the ledger write throws, the row stays 'failed' so the staff retry
    // affordance remains available (a stuck 'retrying' badge has none).
    const statusPatch =
      input.kind === "body"
        ? { body_retrieval_status: "pending", body_retrieval_error: null }
        : {
            attachment_retrieval_status: "retrying",
            attachment_retrieval_error: null,
          };

    await deps.client
      .from(INBOUND_TABLE)
      .update(statusPatch)
      .eq("id", row.id)
      .eq("tenant_id", row.tenant_id);

    return { status: "retry_dispatched", dispatch: dispatch.outcome };
  } finally {
    await releaseWorkClaim(deps.client, {
      tenantId: input.tenantId,
      claimId: claim.claimId,
    });
  }
}
