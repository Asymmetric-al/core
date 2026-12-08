import { listReceivedEmails } from "@asym/email";

import { decryptResendApiKey } from "./crypto";
import {
  dispatchInboundMessage,
  isInboundTenantActive,
  storeInboundMessage,
} from "./inbound-delivery";
import { isRecord } from "../shared/json-coerce";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const MAX_MESSAGES = 25;
const LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
const RECOVERY_PENDING = "inbound_recovery_pending";
const RECOVERY_INCOMPLETE = "inbound_recovery_incomplete";
const DEFERRED_RECOVERY_GRACE_MS = 5 * 60 * 1000;

export async function recoverInboundReplies(
  client: AdminSupabaseClient,
  tenantId: string,
  verifiedAt: string,
  apiKey: string,
): Promise<"deferred" | undefined> {
  if (!(await isInboundTenantActive(client, tenantId))) return "deferred";
  const messages = await listReceivedEmails(apiKey, MAX_MESSAGES);
  const cutoff = Date.now() - LOOKBACK_MS;
  let incomplete = false;
  for (const mail of messages.slice(0, MAX_MESSAGES)) {
    const received = Date.parse(mail.created_at);
    if (!Number.isFinite(received)) {
      incomplete = true;
      continue;
    }
    if (received < cutoff) continue;
    try {
      const { data, error } = await storeInboundMessage(
        client,
        {
          id: mail.id,
          from: mail.from,
          subject: mail.subject,
          to: mail.to ?? [],
          cc: mail.cc ?? [],
          bcc: mail.bcc ?? [],
          receivedAt: mail.created_at,
        },
        {
          id: `recovery/${tenantId}/${mail.id}`,
          recovery: { tenantId, verifiedAt },
        },
      );
      if (error || !isRecord(data))
        throw new Error("Inbound store unavailable");
      if (data.skipped === true) continue;
      if (
        data.stored !== true ||
        data.tenant_id !== tenantId ||
        typeof data.id !== "string"
      ) {
        throw new Error("Inbound store did not return an owned message");
      }
      await dispatchInboundMessage(client, tenantId, data.id, mail.id);
    } catch {
      incomplete = true;
    }
  }
  if (incomplete) throw new Error("Inbound recovery incomplete");
}

export async function resumeDeferredInboundRecovery(
  client: AdminSupabaseClient,
  now: Date,
  limit: number,
) {
  const { data, error } = await client
    .from("tenant_email_settings")
    .select(
      "tenant_id, connection_verified_at, resend_api_key_encrypted, tenants!inner(status)",
    )
    .eq("last_error", RECOVERY_PENDING)
    .eq("is_connected", true)
    .not("connection_verified_at", "is", null)
    .not("resend_api_key_encrypted", "is", null)
    .lte(
      "updated_at",
      new Date(now.getTime() - DEFERRED_RECOVERY_GRACE_MS).toISOString(),
    )
    .eq("tenants.status", "active")
    .order("updated_at", { ascending: true })
    .limit(limit);
  if (error)
    throw new Error("inbound_recovery_resume_failed: " + error.message);
  for (const settings of (data ?? []) as {
    tenant_id: string;
    connection_verified_at: string;
    resend_api_key_encrypted: string;
  }[]) {
    let marker: string | null = null;
    try {
      const outcome = await recoverInboundReplies(
        client,
        settings.tenant_id,
        settings.connection_verified_at,
        decryptResendApiKey(settings.resend_api_key_encrypted),
      );
      if (outcome === "deferred") continue;
    } catch {
      marker = RECOVERY_INCOMPLETE;
    }
    await client
      .from("tenant_email_settings")
      .update({ last_error: marker })
      .eq("tenant_id", settings.tenant_id)
      .eq("connection_verified_at", settings.connection_verified_at)
      .eq("last_error", RECOVERY_PENDING);
  }
}
