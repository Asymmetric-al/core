import { mailClient } from "./gateway";
import { EMAIL_INBOUND_PROCESS_EVENT } from "../workflows/events";
import { requestWorkflowDispatch } from "../workflows/ledger";

import type { getAdminClient } from "@asym/database/supabase/admin";

type AdminClient = NonNullable<ReturnType<typeof getAdminClient>["client"]>;

export function storeInboundMessage(
  client: AdminClient,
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
  return mailClient(client).rpc("mail_inbound_store", {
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

export function dispatchInboundMessage(
  client: AdminClient,
  tenantId: string,
  rowId: string,
  emailId: string,
) {
  return requestWorkflowDispatch(
    { client },
    {
      tenantId,
      productArea: "email",
      workflowName: EMAIL_INBOUND_PROCESS_EVENT,
      subject: { type: "email_inbound_message", id: rowId },
      idempotencyKey: `inbound-email/${emailId}`,
    },
  );
}
