import { EMAIL_INBOUND_PROCESS_EVENT } from "../workflows/events";
import {
  createOrReuseDispatchRequest,
  dispatchWithWorkClaim,
  isInboundResumeKey,
  mapWorkflowDispatchRequestRow,
  requestWorkflowDispatch,
  type RequestWorkflowDispatchDeps,
  type RequestWorkflowDispatchResult,
  type WorkflowDispatchRequest,
  type WorkflowDispatchRequestRow,
} from "../workflows/ledger";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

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
    p_message: {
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
    },
  });
}

export async function isInboundTenantActive(
  client: AdminSupabaseClient,
  tenantId: string,
): Promise<boolean> {
  const { data, error } = await client
    .from("tenants")
    .select("status")
    .eq("id", tenantId)
    .maybeSingle();
  if (error) throw new Error("inbound_tenant_status_failed: " + error.message);
  return (data as { status?: string } | null)?.status === "active";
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
  if (error) throw new Error("inbound_dispatch_scan_failed: " + error.message);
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
  { outcome: "held" } | RequestWorkflowDispatchResult;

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
  if (error) throw new Error("inbound_dispatch_link_failed: " + error.message);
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
  if (error) throw new Error("inbound_dispatch_link_failed: " + error.message);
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
  if (request.status === "dispatched")
    return { outcome: "already_dispatched", request, reused, error: null };
  if (request.status === "dead_letter")
    return {
      outcome: "failed",
      request,
      reused,
      error: request.lastErrorMessage,
    };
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
  if (!(await isInboundTenantActive(client, tenantId)))
    return { outcome: "held" };
  const subject = { type: "email_inbound_message", id: rowId };
  const link = await readInboundLink(client, tenantId, rowId);
  const linked = link
    ? await readDispatchRequest(client, tenantId, link)
    : null;
  if (linked) return dispatchLinkedRequest(client, dispatcher, linked, true);
  const earlier = await client
    .from("workflow_dispatch_requests")
    .select("id, idempotency_key, status, created_at")
    .eq("tenant_id", tenantId)
    .eq("workflow_name", EMAIL_INBOUND_PROCESS_EVENT)
    .eq("subject_type", subject.type)
    .eq("subject_id", rowId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });
  if (earlier.error)
    throw new Error(
      "inbound_dispatch_history_failed: " + earlier.error.message,
    );
  const history = (earlier.data ?? []) as {
    id: string;
    idempotency_key: string;
    status: string;
  }[];
  if (history.length === 0) {
    const providerKey = `inbound-email/${emailId}`;
    const key =
      Array.from(providerKey).length <= 256
        ? providerKey
        : `inbound-email-row/${rowId}`;
    return requestWorkflowDispatch(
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
  const open = history.find(
    (entry) =>
      isInboundResumeKey(rowId, entry.idempotency_key) &&
      (entry.status === "pending" || entry.status === "failed"),
  );
  const reopened = open
    ? await readDispatchRequest(client, tenantId, open.id)
    : null;
  const { request, reused } = reopened
    ? { request: reopened, reused: true }
    : await createOrReuseDispatchRequest(client, {
        tenantId,
        productArea: "email",
        workflowName: EMAIL_INBOUND_PROCESS_EVENT,
        subject,
        idempotencyKey: `inbound-email-resume/${rowId}/${history.length}`,
      });
  const claimed = await client
    .from("email_inbound_messages")
    .update({ initial_dispatch_request_id: request.id })
    .eq("id", rowId)
    .eq("tenant_id", tenantId)
    .is("initial_dispatch_request_id", null)
    .select("id");
  if (claimed.error)
    throw new Error("inbound_dispatch_link_failed: " + claimed.error.message);
  if ((claimed.data ?? []).length > 0)
    return dispatchLinkedRequest(client, dispatcher, request, reused);
  const winnerId = await readInboundLink(client, tenantId, rowId);
  const winner = winnerId
    ? await readDispatchRequest(client, tenantId, winnerId)
    : null;
  if (!winner) return { outcome: "pending", request, reused, error: null };
  return dispatchLinkedRequest(client, dispatcher, winner, true);
}
