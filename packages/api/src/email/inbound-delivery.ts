import { EMAIL_INBOUND_PROCESS_EVENT } from "../workflows/events";
import {
  requestWorkflowDispatch,
  type RequestWorkflowDispatchDeps,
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

export async function findInboundMessagesWithoutDispatch(
  client: AdminSupabaseClient,
  limit: number,
): Promise<{ id: string; tenant_id: string; resend_email_id: string }[]> {
  const { data, error } = await client
    .from("email_inbound_messages")
    .select("id, tenant_id, resend_email_id")
    .is("initial_dispatch_request_id", null)
    .not("tenant_id", "is", null)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(limit);
  if (error) throw new Error("inbound_dispatch_scan_failed: " + error.message);
  return data ?? [];
}

export function dispatchInboundMessage(
  client: AdminSupabaseClient,
  tenantId: string,
  rowId: string,
  emailId: string,
  dispatcher?: RequestWorkflowDispatchDeps["dispatcher"],
) {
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
      subject: { type: "email_inbound_message", id: rowId },
      idempotencyKey: key,
    },
  );
}
