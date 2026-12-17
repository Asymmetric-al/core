import { rpcArgs, toJsonObject } from "@asym/database/types";
import type { z } from "zod";

import type { batchRequestSchema } from "./route";
import type { ContributionBatchPayload } from "./types";

export interface ReceiptResendBatchRecord {
  id: string;
  stagedGiftId: string;
  receiptStatus?: string | null;
  expectedFactsVersion?: number;
  resendOf?: string;
  payload?: ContributionBatchPayload;
}

type ReceiptResendItem = {
  donation_id: string;
  staged_gift_id: string;
  expected_facts_version?: number;
  resend_of?: string;
  copy?: true;
};

function receiptResendItem(record: ReceiptResendBatchRecord) {
  const item: ReceiptResendItem = {
    donation_id: record.id,
    staged_gift_id: record.stagedGiftId,
  };

  if (record.expectedFactsVersion !== undefined) {
    item.expected_facts_version = record.expectedFactsVersion;
  }

  if (record.resendOf) {
    item.resend_of = record.resendOf;
  }

  if (record.receiptStatus === "sent") {
    item.copy = true;
  }

  return item;
}

export function requestReceiptResendsArgs(input: {
  tenantId: string;
  confirmationToken: string;
  reason: string;
  records: readonly ReceiptResendBatchRecord[];
  previewSnapshot?:
    | z.infer<typeof batchRequestSchema>["previewSnapshot"]
    | null;
}) {
  const batchKey = input.confirmationToken.trim();

  return rpcArgs("request_receipt_resends", {
    p_tenant_id: input.tenantId,
    p_batch_key: batchKey,
    p_items: input.records.map(receiptResendItem),
    p_reason: input.reason.trim(),
    p_source_surface: "bulk_action",
    p_selection: toJsonObject({ records: input.records }),
    p_preview: toJsonObject(input.previewSnapshot ?? {}),
    p_confirmation: { confirmationToken: batchKey },
  });
}
