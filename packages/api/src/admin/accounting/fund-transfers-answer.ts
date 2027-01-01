import { z } from "zod";

import { BLOCKED } from "./answer";
import { ENTRY_CENTS_LIMIT } from "./entries-answer";
import { restrictionKeySchema } from "./terms-answer";

import type { PolicyBlock } from "./answer";
import type { JsonObject } from "@asym/database/types";

export const askedTransferSchema = z
  .strictObject({
    entryDate: z.iso.date(),
    entryKind: z.enum(["ordinary", "adjusting"]),
    reason: z.string(),
    reference: z.string().nullable(),
    accountId: z.guid(),
    fromFundId: z.guid(),
    toFundId: z.guid(),
    restrictionKey: restrictionKeySchema.nullable(),
    amountCents: z.number().int().positive().max(ENTRY_CENTS_LIMIT),
    sameTerms: z.boolean(),
  })
  .refine(({ fromFundId, toFundId }) => fromFundId !== toFundId);

export type AskedTransfer = z.infer<typeof askedTransferSchema>;

export const transferArgument = (transfer: AskedTransfer): JsonObject => ({
  entry_date: transfer.entryDate,
  entry_kind: transfer.entryKind,
  reason: transfer.reason,
  reference: transfer.reference,
  account_id: transfer.accountId,
  from_fund_id: transfer.fromFundId,
  to_fund_id: transfer.toFundId,
  restriction_key: transfer.restrictionKey,
  amount: transfer.amountCents,
  same_terms: transfer.sameTerms,
});

export const TRANSFER_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup before you move any money.",
};
