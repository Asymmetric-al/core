import { createHash, randomUUID } from "node:crypto";
import { rpcArgs } from "@asym/database/types";
import type { JsonObject } from "@asym/database/types";

export const LIVE_SOURCE_SURFACES = [
  "contribution_hub",
  "donor_crm_record",
] as const;

export type LiveSourceSurface = (typeof LIVE_SOURCE_SURFACES)[number];

export function requestReceiptResendArgs(input: {
  tenantId: string;
  donationId: string;
  stagedGiftId: string;
  resendOf: string | null;
  requestKey: string;
  surface: LiveSourceSurface;
  expectedFactsVersion?: number;
  copy?: boolean;
  evidence?: Record<string, string> | null;
  replayOnly?: boolean;
}) {
  let evidence: JsonObject | null = input.evidence ?? null;

  if (input.expectedFactsVersion !== undefined) {
    evidence = {
      ...evidence,
      expectedFactsVersion: input.expectedFactsVersion,
    };

    if (input.copy !== undefined) {
      evidence.copy = input.copy;
    }

    if (input.replayOnly) {
      evidence.replayOnly = true;
    }
  }

  return rpcArgs("request_receipt_resend", {
    p_tenant_id: input.tenantId,
    p_donation_id: input.donationId,
    p_staged_gift_id: input.stagedGiftId,
    p_resend_of: input.resendOf,
    p_request_key: input.requestKey,
    p_source_surface: input.surface,
    p_evidence: evidence,
  });
}

export const DEFAULT_APPROVAL_REASON =
  "Approved and posted from Mission Control";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function approveIdempotencyKey(
  rawKey: string | null | undefined,
  tenantId: string,
  stagedGiftId: string,
): string {
  const trimmed = rawKey?.trim() ?? "";

  if (!trimmed) {
    return randomUUID();
  }

  if (UUID_PATTERN.test(trimmed)) {
    return trimmed;
  }

  const hex = createHash("sha256")
    .update(`approve_staged_gift:${tenantId}:${stagedGiftId}:${trimmed}`)
    .digest("hex");

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function approveStagedGiftArgs(input: {
  tenantId: string;
  stagedGiftId: string;
  expectedUpdatedAt: string;
  idempotencyKey: string | null | undefined;
  reason: string | null | undefined;
}) {
  const note = input.reason?.trim() ?? "";

  return {
    p_tenant_id: input.tenantId,
    p_staged_gift_id: input.stagedGiftId,
    p_expected_updated_at: input.expectedUpdatedAt,
    p_idempotency_key: approveIdempotencyKey(
      input.idempotencyKey,
      input.tenantId,
      input.stagedGiftId,
    ),
    p_reason: note.length > 0 ? note : DEFAULT_APPROVAL_REASON,
  };
}

export function closeReturnedGiftArgs(input: {
  tenantId: string;
  stagedGiftId: string;
}) {
  return {
    p_tenant_id: input.tenantId,
    p_staged_gift_id: input.stagedGiftId,
  };
}

export function relinkStagedGiftDonorArgs(input: {
  tenantId: string;
  stagedGiftId: string;
  donorId: string;
  expectedUpdatedAt: string;
  reason: string;
  surface: LiveSourceSurface;
  confirmed: boolean;
}) {
  return {
    p_tenant_id: input.tenantId,
    p_staged_gift_id: input.stagedGiftId,
    p_donor_id: input.donorId,
    p_expected_updated_at: input.expectedUpdatedAt,
    p_reason: input.reason,
    p_source_surface: input.surface,
    p_confirmed: input.confirmed,
  };
}
