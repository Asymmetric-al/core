import { toJsonObject } from "@asym/database/types";
import { z } from "zod";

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

import type {
  WorkflowLedgerClient,
  InboundStoreClient,
  WorkflowReader,
} from "../workflows/ledger-client";
import type { JsonObject } from "@asym/database/types";

export { isInboundTenantActive } from "./inbound-tenant";

const workflowDispatchRequestRowSchema: z.ZodType<WorkflowDispatchRequestRow> =
  z.object({
    id: z.string(),
    tenant_id: z.string(),
    product_area: z.string(),
    workflow_name: z.string(),
    subject_type: z.string(),
    subject_id: z.string(),
    idempotency_key: z.string(),
    schema_version: z.number(),
    status: z.enum([
      "pending",
      "processing",
      "dispatched",
      "failed",
      "dead_letter",
    ]),
    dispatch_attempts: z.number(),
    next_attempt_at: z.string(),
    last_error_code: z.string().nullable(),
    last_error_message: z.string().nullable(),
    event_ids: z.array(z.string()).catch([]),
    context: z
      .record(
        z.string(),
        z.union([z.string(), z.number(), z.boolean(), z.null()]),
      )
      .catch({}),
    dispatched_at: z.string().nullable(),
    dead_letter_at: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  });

export function storeInboundMessage(
  client: InboundStoreClient,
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
    payload?: JsonObject;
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
  client: WorkflowReader<"email_inbound_messages">,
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

  return (data ?? []).map(({ id, tenant_id, resend_email_id }) => ({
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
  client: WorkflowLedgerClient,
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

  if (!data) {
    return null;
  }

  const parsed = workflowDispatchRequestRowSchema.safeParse(data);

  if (!parsed.success) {
    throw new Error("inbound_dispatch_link_failed: malformed dispatch request");
  }

  return mapWorkflowDispatchRequestRow(parsed.data);
}

async function readInboundLink(
  client: WorkflowLedgerClient,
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
  client: WorkflowLedgerClient,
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

function codePointLength(value: string): number {
  let count = 0;

  for (
    let index = 0;
    index < value.length;
    index += (value.codePointAt(index) ?? 0) > 65_535 ? 2 : 1
  ) {
    count += 1;
  }

  return count;
}

export async function dispatchInboundMessage(
  client: WorkflowLedgerClient,
  tenantId: string,
  rowId: string,
  emailId: string,
  dispatcher?: Dispatcher,
  requestDispatch: typeof requestWorkflowDispatch = requestWorkflowDispatch,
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

  const [latest] = history;

  if (!latest) {
    const providerKey = `inbound-email/${emailId}`;

    const key =
      codePointLength(providerKey) <= 256
        ? providerKey
        : `inbound-email-row/${rowId}`;

    return await requestDispatch(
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
