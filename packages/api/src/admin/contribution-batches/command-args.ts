import { rpcArgs, toJsonObject } from "@asym/database/types";

import type { ContributionBatchPayload } from "./types";

export interface ReceiptResendBatchRecord {
  id: string;
  stagedGiftId: string;
  receiptStatus?: string | null;
  expectedFactsVersion?: number;
  resendOf?: string;
  payload?: ContributionBatchPayload;
}

export function requestReceiptResendsArgs(input: {
  tenantId: string;
  confirmationToken: string;
  reason: string;
  records: readonly ReceiptResendBatchRecord[];
  previewSnapshot?: Record<string, unknown> | null;
}) {
  const batchKey = input.confirmationToken.trim();

  return rpcArgs("request_receipt_resends", {
    p_tenant_id: input.tenantId,
    p_batch_key: batchKey,
    p_items: input.records.map((record) => ({
      donation_id: record.id,
      staged_gift_id: record.stagedGiftId,
      ...(record.expectedFactsVersion === undefined
        ? {}
        : { expected_facts_version: record.expectedFactsVersion }),
      ...(record.resendOf ? { resend_of: record.resendOf } : {}),
      ...(record.receiptStatus === "sent" ? { copy: true } : {}),
    })),
    p_reason: input.reason.trim(),
    p_source_surface: "bulk_action",
    p_selection: toJsonObject({ records: input.records }),
    p_preview: toJsonObject(input.previewSnapshot ?? {}),
    p_confirmation: { confirmationToken: batchKey },
  });
}
