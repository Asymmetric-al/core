import { listReceivedEmails } from "@asym/email";

import { decryptResendApiKey } from "./crypto";
import {
  dispatchInboundMessage,
  isInboundTenantActive,
  storeInboundMessage,
} from "./inbound-delivery";
import { isRecord } from "../shared/json-coerce";
import { HandoffAndReleaseError } from "../workflows/ledger";
import type { ClaimReleaseFailure } from "../workflows/ledger";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const MAX_MESSAGES = 25;
const LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
const RECOVERY_PENDING = "inbound_recovery_pending";

export type DeferredRecoveryFailure =
  | { operation: "record-inbound-outcome"; settingsId: string }
  | { operation: "release-claim"; requestId: string; claimNoLongerHeld?: true }
  | { operation: "dispatch-message"; messageId: string };

export function releaseFailure(
  requestId: string,
  release: ClaimReleaseFailure,
): DeferredRecoveryFailure {
  return release === "not-held"
    ? { operation: "release-claim", requestId, claimNoLongerHeld: true }
    : { operation: "release-claim", requestId };
}

export interface InboundRecoveryDeps {
  decryptResendApiKey?: typeof decryptResendApiKey;
  isInboundTenantActive?: typeof isInboundTenantActive;
  listReceivedEmails?: typeof listReceivedEmails;
  storeInboundMessage?: typeof storeInboundMessage;
  dispatchInboundMessage?: typeof dispatchInboundMessage;
}

export class DeferredRecoveryError extends Error {
  constructor(readonly failures: DeferredRecoveryFailure[]) {
    super("inbound_recovery_outcome_record_failed");
  }
}

export async function recoverInboundReplies(
  client: AdminSupabaseClient,
  tenantId: string,
  verifiedAt: string,
  apiKey: string,
  reportFailure?: (failure: DeferredRecoveryFailure) => void,
  deps?: InboundRecoveryDeps,
): Promise<"deferred" | undefined> {
  const checkActive = deps?.isInboundTenantActive ?? isInboundTenantActive;
  const listMessages = deps?.listReceivedEmails ?? listReceivedEmails;
  const storeMessage = deps?.storeInboundMessage ?? storeInboundMessage;

  const dispatchMessage =
    deps?.dispatchInboundMessage ?? dispatchInboundMessage;

  if (!(await checkActive(client, tenantId))) {
    return "deferred";
  }

  const messages = await listMessages(apiKey, MAX_MESSAGES);
  const cutoff = Date.now() - LOOKBACK_MS;
  let incomplete = false;

  for (const mail of messages.slice(0, MAX_MESSAGES)) {
    const received = Date.parse(mail.created_at);

    if (!Number.isFinite(received)) {
      incomplete = true;
      continue;
    }

    if (received < cutoff) {
      continue;
    }

    try {
      const { data, error } = await storeMessage(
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

      if (error || !isRecord(data)) {
        throw new Error("Inbound store unavailable");
      }

      if (data.skipped === true) {
        continue;
      }

      if (
        data.stored !== true ||
        data.tenant_id !== tenantId ||
        typeof data.id !== "string"
      ) {
        throw new Error("Inbound store did not return an owned message");
      }

      try {
        const result = await dispatchMessage(
          client,
          tenantId,
          data.id,
          mail.id,
        );

        if ("claimReleaseFailed" in result && result.claimReleaseFailed) {
          reportFailure?.(
            releaseFailure(result.request.id, result.claimReleaseFailed),
          );
        }
      } catch (error) {
        reportFailure?.({
          operation: "dispatch-message",
          messageId: data.id,
        });

        if (error instanceof HandoffAndReleaseError) {
          reportFailure?.(releaseFailure(error.requestId, error.release));
        }

        throw error;
      }
    } catch {
      incomplete = true;
    }
  }

  if (incomplete) {
    throw new Error("Inbound recovery incomplete");
  }
}

export async function resumeDeferredInboundRecovery(
  client: AdminSupabaseClient,
  _now: Date,
  limit: number,
  deps?: InboundRecoveryDeps,
) {
  const decryptKey = deps?.decryptResendApiKey ?? decryptResendApiKey;

  const { data, error } = await client
    .from("tenant_email_settings")
    .select(
      "id, tenant_id, connection_verified_at, resend_api_key_encrypted, tenants!inner(status)",
    )
    .eq("last_error", RECOVERY_PENDING)
    .eq("is_connected", true)
    .not("connection_verified_at", "is", null)
    .not("resend_api_key_encrypted", "is", null)
    .eq("tenants.status", "active")
    .order("updated_at", { ascending: true })
    .limit(limit);

  if (error) {
    throw new Error(`inbound_recovery_resume_failed: ${error.message}`);
  }

  const failures: DeferredRecoveryFailure[] = [];

  for (const settings of (data ?? []) as {
    id: string;
    tenant_id: string;
    connection_verified_at: string;
    resend_api_key_encrypted: string;
  }[]) {
    let outcome: "recovered" | "incomplete" = "recovered";

    try {
      const recovery = await recoverInboundReplies(
        client,
        settings.tenant_id,
        settings.connection_verified_at,
        decryptKey(settings.resend_api_key_encrypted),
        (failure) => failures.push(failure),
        deps,
      );

      if (recovery === "deferred") {
        continue;
      }
    } catch {
      outcome = "incomplete";
    }

    try {
      const { error } = await client.rpc(
        "mark_tenant_email_settings_inbound_proven",
        {
          p_settings_id: settings.id,
          p_connection_verified_at: settings.connection_verified_at,
          p_outcome: outcome,
        },
      );

      if (error) {
        throw error;
      }
    } catch {
      failures.push({
        operation: "record-inbound-outcome",
        settingsId: settings.id,
      });
    }
  }

  if (failures.length) {
    throw new DeferredRecoveryError(failures);
  }
}
