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
  const globalStore = globalThis as Record<
    symbol,
    AsyncLocalStorage<WorkerClientProvider> | undefined
  >;

  if (!globalStore[WORKER_CLIENT_STORAGE_KEY]) {
    globalStore[WORKER_CLIENT_STORAGE_KEY] =
      new AsyncLocalStorage<WorkerClientProvider>();
  }

  return globalStore[WORKER_CLIENT_STORAGE_KEY]!;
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
  status: "deferred" | "routed" | "skipped";
  conversationId: string | null;
  messageId: string | null;
  reason: string;
}

/**
 * Routes a verified Resend inbound email into the tenant's Support Hub inbox.
 * Tenant resolution must happen before this function is called; this function
 * then resolves the inbox, threads by email headers or subject/contact fallback,
 * and inserts the support message through the active adapter.
 */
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
  const inboxId = await resolveInboxId(client, parsed.data);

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

  if ((tenantStatus.data as { status?: string } | null)?.status !== "active") {
    throw new Error("inbound_tenant_inactive");
  }

  const { data, error } = await client.rpc(
    "inbound_email_route_to_support_hub",
    rpcArgs("inbound_email_route_to_support_hub", {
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
    }),
  );

  if (error) {
    throw new Error(
      `inbound_route_to_support_hub_failed: ${error.message ?? error.code ?? "failed"}`,
    );
  }

  const routed = (data ?? {}) as {
    outcome?: string;
    conversation_id?: string | null;
    message_id?: string | null;
    created?: boolean;
  };

  if (routed.outcome === "tenant_inactive") {
    throw new Error("inbound_tenant_inactive");
  }

  return {
    status: "routed",
    conversationId: routed.conversation_id ?? null,
    messageId: routed.message_id ?? null,
    reason: routed.created
      ? "created a new Support Hub conversation."
      : "threaded inbound email into an existing Support Hub conversation.",
  };
}

async function resolveInboxId(
  client: InboundWorkerClient,
  envelope: z.infer<typeof inboundEmailEnvelopeSchema>,
): Promise<string | null> {
  if (envelope.inboxId) {
    return envelope.inboxId;
  }

  const { data, error } = await client
    .from("support_inboxes")
    .select("id, inbound_address")
    .eq("tenant_id", envelope.tenantId!);

  if (error) {
    throw new Error(`inbound_inbox_lookup_failed: ${error.message}`);
  }

  const recipients = new Set(
    [...envelope.toAddresses, ...envelope.ccAddresses, ...envelope.bccAddresses]
      .map((address) => extractEmailAddress(address))
      .filter((address): address is string => Boolean(address)),
  );

  const match = (data ?? []).find((inbox) =>
    recipients.has(String(inbox.inbound_address ?? "").toLowerCase()),
  );

  return match?.id ? String(match.id) : null;
}
