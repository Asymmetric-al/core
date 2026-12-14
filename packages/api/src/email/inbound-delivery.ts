import { isInboundTenantActive } from "./inbound-tenant";
import { EMAIL_INBOUND_PROCESS_EVENT } from "../workflows/events";
import {
  dispatchWithWorkClaim,
  isInboundResumeKey,
  mapWorkflowDispatchRequestRow,
  requestWorkflowDispatch,
} from "../workflows/ledger";
import type {
  RequestWorkflowDispatchDeps,
  RequestWorkflowDispatchResult,
  WorkflowDispatchRequest,
  WorkflowDispatchRequestRow,
} from "../workflows/ledger";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { toJsonObject } from "@asym/database/types";

export { isInboundTenantActive } from "./inbound-tenant";

export function storeInboundMessage(
  client: AdminSupabaseClient,
  envelope: {
    id: string;
    from: string | null;
    subject: string | null;
    to: string[];
    cc: string[];
    bcc: string[];
    receivedAt: string;
  },
  event: {
    id: string;
    legacyId?: string;
    payload?: Record<string, unknown>;
    recovery?: { tenantId: string; verifiedAt: string };
  },
) {
  return client.rpc("mail_inbound_store", {
    p_message: toJsonObject({
      resend_email_id: envelope.id,
      event_id: event.id,
      legacy_event_id: event.legacyId,
      from_email: envelope.from,
      subject: envelope.subject,
      to_recipients: envelope.to,
      cc_recipients: envelope.cc,
      bcc_recipients: envelope.bcc,
      received_at: envelope.receivedAt,
      payload: event.payload,
      recovery_tenant_id: event.recovery?.tenantId,
      recovery_verified_at: event.recovery?.verifiedAt,
    }),
  });
}

export async function findInboundMessagesWithoutDispatch(
  client: AdminSupabaseClient,
  limit: number,
): Promise<{ id: string; tenant_id: string; resend_email_id: string }[]> {
  const { data, error } = await client
    .from("email_inbound_messages")
    .select("id, tenant_id, resend_email_id, tenants!inner(status)")
    .is("initial_dispatch_request_id", null)
    .not("tenant_id", "is", null)
    .eq("tenants.status", "active")
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(limit);

  if (error) {
    throw new Error(`inbound_dispatch_scan_failed: ${error.message}`);
  }

  return (
    (data ?? []) as {
      id: string;
      tenant_id: string;
      resend_email_id: string;
    }[]
  ).map(({ id, tenant_id, resend_email_id }) => ({
    id,
    tenant_id,
    resend_email_id,
  }));
}

export type InboundDispatchResult =
  | { outcome: "held" }
  | RequestWorkflowDispatchResult;

type Dispatcher = RequestWorkflowDispatchDeps["dispatcher"];

async function readDispatchRequest(
  client: AdminSupabaseClient,
  tenantId: string,
  id: string,
): Promise<WorkflowDispatchRequest | null> {
  const { data, error } = await client
    .from("workflow_dispatch_requests")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .maybeSingle();

  if (error) {
    throw new Error(`inbound_dispatch_link_failed: ${error.message}`);
  }

  return data
    ? mapWorkflowDispatchRequestRow(data as WorkflowDispatchRequestRow)
    : null;
}

async function readInboundLink(
  client: AdminSupabaseClient,
  tenantId: string,
  rowId: string,
): Promise<string | null> {
  const { data, error } = await client
    .from("email_inbound_messages")
    .select("initial_dispatch_request_id")
    .eq("id", rowId)
    .eq("tenant_id", tenantId)
    .maybeSingle();

  if (error) {
    throw new Error(`inbound_dispatch_link_failed: ${error.message}`);
  }

  return (
    (data as { initial_dispatch_request_id?: string | null } | null)
      ?.initial_dispatch_request_id ?? null
  );
}

async function dispatchLinkedRequest(
  client: AdminSupabaseClient,
  dispatcher: Dispatcher,
  request: WorkflowDispatchRequest,
  reused: boolean,
): Promise<RequestWorkflowDispatchResult> {
  if (request.status === "dispatched") {
    return { outcome: "already_dispatched", request, reused, error: null };
  }

  if (request.status === "dead_letter") {
    return {
      outcome: "failed",
      request,
      reused,
      error: request.lastErrorMessage,
    };
  }

  const result = await dispatchWithWorkClaim(
    { client, dispatcher },
    request,
    "inbound-email-resume",
  );

  return { ...result, reused };
}

export async function dispatchInboundMessage(
  client: AdminSupabaseClient,
  tenantId: string,
  rowId: string,
  emailId: string,
  dispatcher?: Dispatcher,
): Promise<InboundDispatchResult> {
  if (!(await isInboundTenantActive(client, tenantId))) {
    return { outcome: "held" };
  }

  const subject = { type: "email_inbound_message", id: rowId };
  const link = await readInboundLink(client, tenantId, rowId);

  const linked = link
    ? await readDispatchRequest(client, tenantId, link)
    : null;

  if (linked) {
    return await dispatchLinkedRequest(client, dispatcher, linked, true);
  }

  const earlier = await client
    .from("workflow_dispatch_requests")
    .select("id, idempotency_key, status, dispatch_attempts, created_at")
    .eq("tenant_id", tenantId)
    .eq("workflow_name", EMAIL_INBOUND_PROCESS_EVENT)
    .eq("subject_type", subject.type)
    .eq("subject_id", rowId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });

  if (earlier.error) {
    throw new Error(
      `inbound_dispatch_history_failed: ${earlier.error.message}`,
    );
  }

  const history = (earlier.data ?? []) as {
    id: string;
    idempotency_key: string;
    status: string;
    dispatch_attempts: number;
  }[];

  if (history.length === 0) {
    const providerKey = `inbound-email/${emailId}`;

    const key =
      Array.from(providerKey).length <= 256
        ? providerKey
        : `inbound-email-row/${rowId}`;

    return await requestWorkflowDispatch(
      { client, dispatcher },
      {
        tenantId,
        productArea: "email",
        workflowName: EMAIL_INBOUND_PROCESS_EVENT,
        subject,
        idempotencyKey: key,
      },
    );
  }

  const latest = history[0]!;

  const reusable =
    isInboundResumeKey(rowId, latest.idempotency_key) &&
    latest.status === "pending" &&
    latest.dispatch_attempts === 0;

  const previous = await readDispatchRequest(client, tenantId, latest.id);

  if (!previous) {
    throw new Error("inbound_dispatch_history_failed: missing request");
  }

  return await dispatchWithWorkClaim(
    { client, dispatcher },
    previous,
    "inbound-email-resume",
    reusable ? undefined : `inbound-email-resume/${rowId}/${history.length}`,
  );
}
