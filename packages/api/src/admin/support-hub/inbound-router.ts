import { AsyncLocalStorage } from "node:async_hooks";

import { z } from "zod";

import { extractEmailAddress } from "../../email/address";

import type { getAdminClient } from "@asym/database/supabase/admin";
import { rpcArgs } from "@asym/database/types";

export type InboundWorkerClient = NonNullable<
  ReturnType<typeof getAdminClient>["client"]
>;

const WORKER_CLIENT_STORAGE_KEY = Symbol.for("asym.inboundWorkerClient");

type WorkerClientProvider = () => InboundWorkerClient;

function getWorkerClientStorage(): AsyncLocalStorage<WorkerClientProvider> {
  const globalStore: typeof globalThis & {
    [WORKER_CLIENT_STORAGE_KEY]?: AsyncLocalStorage<WorkerClientProvider>;
  } = globalThis;

  const existing = globalStore[WORKER_CLIENT_STORAGE_KEY];

  if (existing) {
    return existing;
  }

  const created = new AsyncLocalStorage<WorkerClientProvider>();
  globalStore[WORKER_CLIENT_STORAGE_KEY] = created;

  return created;
}

export function runWithInboundWorkerClient<T>(
  provider: WorkerClientProvider,
  fn: () => Promise<T>,
): Promise<T> {
  return getWorkerClientStorage().run(provider, fn);
}

function activeWorkerClient(
  override?: InboundWorkerClient,
): InboundWorkerClient {
  if (override) {
    return override;
  }

  const provider = getWorkerClientStorage().getStore();

  if (!provider) {
    throw new Error("inbound_worker_client_required");
  }

  return provider();
}

/**
 * Inbound email → Support Hub conversation routing.
 */

export const inboundEmailEnvelopeSchema = z.object({
  tenantId: z.string().min(1).nullable(),
  resendEmailId: z.string().min(1),
  inboundEmailRowId: z.string().min(1).nullable().optional(),
  dispatchRequestId: z.string().min(1).optional(),
  checkSavedRoute: z.boolean().optional(),
  inboxId: z.string().min(1).nullable(),
  fromAddress: z.string().min(1),
  fromName: z.string().min(1).nullable().optional(),
  toAddresses: z.array(z.string().min(1)),
  ccAddresses: z.array(z.string().min(1)).default([]),
  bccAddresses: z.array(z.string().min(1)).default([]),
  subject: z.string().nullable(),
  messageIdHeader: z.string().min(1).nullable().optional(),
  inReplyToHeader: z.string().nullable(),
  referencesHeaders: z.array(z.string()),
  bodyText: z.string(),
  bodyHtml: z.string().nullable(),
  receivedAt: z.string().min(1),
});

export type InboundEmailEnvelope = z.infer<typeof inboundEmailEnvelopeSchema>;

export interface InboundRouterResult {
  status: "deferred" | "routed" | "skipped" | "superseded";
  conversationId: string | null;
  messageId: string | null;
  reason: string;
}

const routeReplySchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("routed"),
    conversation_id: z.string().min(1),
    message_id: z.string().min(1),
    created: z.boolean(),
  }),
  z.object({ outcome: z.literal("tenant_inactive") }),
  z.object({ outcome: z.literal("superseded") }),
]);

function describeReplyIssue(error: z.ZodError): string {
  const [issue] = error.issues;

  if (!issue) {
    return "reply: shape mismatch";
  }

  const path = issue.path.length > 0 ? issue.path.join(".") : "reply";

  return `${path}: ${issue.message}`;
}

async function resolveInboxId(
  client: InboundWorkerClient,
  tenantId: string,
  envelope: z.infer<typeof inboundEmailEnvelopeSchema>,
): Promise<string | null> {
  if (envelope.inboxId) {
    return envelope.inboxId;
  }

  const { data, error } = await client
    .from("support_inboxes")
    .select("id, inbound_address")
    .eq("tenant_id", tenantId);

  if (error) {
    throw new Error(`inbound_inbox_lookup_failed: ${error.message}`);
  }

  const recipients = new Set<string>();

  for (const address of [
    ...envelope.toAddresses,
    ...envelope.ccAddresses,
    ...envelope.bccAddresses,
  ]) {
    const extracted = extractEmailAddress(address);

    if (extracted) {
      recipients.add(extracted);
    }
  }

  const match = (data ?? []).find((inbox) =>
    recipients.has((inbox.inbound_address ?? "").toLowerCase()),
  );

  return match?.id ?? null;
}

export async function routeInboundToSupportHub(
  envelope: InboundEmailEnvelope,
  workerClient?: InboundWorkerClient,
): Promise<InboundRouterResult> {
  const parsed = inboundEmailEnvelopeSchema.safeParse(envelope);

  if (!parsed.success) {
    return {
      status: "skipped",
      conversationId: null,
      messageId: null,
      reason: `invalid envelope: ${parsed.error.issues[0]?.message ?? "shape mismatch"}`,
    };
  }

  if (!parsed.data.tenantId) {
    return {
      status: "skipped",
      conversationId: null,
      messageId: null,
      reason: "tenantId is required before routing inbound support email.",
    };
  }

  if (!parsed.data.inboundEmailRowId) {
    return {
      status: "skipped",
      conversationId: null,
      messageId: null,
      reason:
        "inboundEmailRowId is required before routing inbound support email.",
    };
  }

  const client = activeWorkerClient(workerClient);

  const inboxId = await resolveInboxId(
    client,
    parsed.data.tenantId,
    parsed.data,
  );

  if (!inboxId) {
    return {
      status: "skipped",
      conversationId: null,
      messageId: null,
      reason: "no Support Hub inbox matched the inbound recipients.",
    };
  }

  const tenantStatus = await client
    .from("tenants")
    .select("status")
    .eq("id", parsed.data.tenantId)
    .maybeSingle();

  if (tenantStatus.error) {
    throw new Error(
      `inbound_tenant_status_failed: ${tenantStatus.error.message ?? tenantStatus.error.code ?? "failed"}`,
    );
  }

  if (tenantStatus.data?.status !== "active") {
    throw new Error("inbound_tenant_inactive");
  }

  const args = rpcArgs("inbound_email_route_to_support_hub", {
    p_expected_tenant_id: parsed.data.tenantId,
    p_inbound_email_id: parsed.data.inboundEmailRowId,
    p_inbox_id: inboxId,
    p_from_address: parsed.data.fromAddress,
    p_from_name: parsed.data.fromName ?? null,
    p_to_addresses: parsed.data.toAddresses,
    p_cc_addresses: parsed.data.ccAddresses,
    p_bcc_addresses: parsed.data.bccAddresses,
    p_subject: parsed.data.subject,
    p_message_id_header: parsed.data.messageIdHeader ?? null,
    p_in_reply_to_header: parsed.data.inReplyToHeader,
    p_references_headers: parsed.data.referencesHeaders,
    p_body_text: parsed.data.bodyText,
    p_body_html: parsed.data.bodyHtml,
    p_received_at: parsed.data.receivedAt,
  });

  const { data, error } = parsed.data.dispatchRequestId
    ? await client.rpc("inbound_email_route_dispatch", {
        ...args,
        p_dispatch_request_id: parsed.data.dispatchRequestId,
        p_check_saved_route: parsed.data.checkSavedRoute ?? false,
      })
    : await client.rpc("inbound_email_route_to_support_hub", args);

  if (error) {
    throw new Error(
      `inbound_route_to_support_hub_failed: ${error.message ?? error.code ?? "failed"}`,
    );
  }

  const reply = routeReplySchema.safeParse(data);

  if (!reply.success) {
    throw new Error(
      `inbound_route_reply_invalid: ${describeReplyIssue(reply.error)}`,
    );
  }

  const routed = reply.data;

  if (routed.outcome === "superseded") {
    return {
      status: "superseded",
      conversationId: null,
      messageId: null,
      reason: "A newer inbound request owns the routing decision.",
    };
  }

  if (routed.outcome === "tenant_inactive") {
    throw new Error("inbound_tenant_inactive");
  }

  return {
    status: "routed",
    conversationId: routed.conversation_id,
    messageId: routed.message_id,
    reason: routed.created
      ? "created a new Support Hub conversation."
      : "threaded inbound email into an existing Support Hub conversation.",
  };
}
