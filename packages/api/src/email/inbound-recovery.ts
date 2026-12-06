import { listReceivedEmails } from "@asym/email";

import {
  dispatchInboundMessage,
  isInboundTenantActive,
  storeInboundMessage,
} from "./inbound-delivery";
import { isRecord } from "../shared/json-coerce";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const MAX_MESSAGES = 25;
const LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

export async function recoverInboundReplies(
  client: AdminSupabaseClient,
  tenantId: string,
  verifiedAt: string,
  apiKey: string,
) {
  if (!(await isInboundTenantActive(client, tenantId))) return;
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
