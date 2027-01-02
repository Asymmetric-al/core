import { z } from "zod";

import { decisionRow } from "./evidence-review-rows";
import { payoutPreviewSchema } from "./payouts-by-hand-answer";
import { evidenceLineRow, heldRow } from "./releases-rows";

export const payoutPreviewRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    may_choose: z.boolean(),
    refusals: z.array(
      z
        .object({
          reason: z.string(),
          difference: z.number().nullish(),
          fund_id: z.string().nullish(),
          until: z.string().nullish(),
        })
        .transform((row) => ({
          reason: row.reason,
          difference: row.difference ?? null,
          fundId: row.fund_id ?? null,
          until: row.until ?? null,
        })),
    ),
    blocks: z.array(heldRow),
    payout: z
      .object({
        fact_id: z.string(),
        payout_id: z.string(),
        event: z.string(),
        undoes: z.string().nullish(),
        amount: z.number(),
        state: z.string(),
        happened_on: z.string(),
        accounting_date: z.string().nullable(),
      })
      .transform((row) => ({
        factId: row.fact_id,
        payoutId: row.payout_id,
        event: row.event,
        undoes: row.undoes ?? null,
        amount: row.amount,
        state: row.state,
        happenedOn: row.happened_on,
        accountingDate: row.accounting_date,
      })),
    recorded: z.array(evidenceLineRow),
    decision: decisionRow.nullable(),
    review_sha256: z.string().nullable(),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    mayChoose: row.may_choose,
    refusals: row.refusals,
    blocks: row.blocks,
    payout: row.payout,
    recorded: row.recorded,
    decision: row.decision,
    previewSha256: row.review_sha256,
  }))
  .pipe(payoutPreviewSchema);

export const payoutNotPostedRow = z.union([
  z.object({
    outcome: z.literal("invalid"),
    reason: z.enum(["reason_missing", "reason_too_long"]),
  }),
  z
    .object({ outcome: z.literal("refused") })
    .transform(() => ({ reason: "payout_refused" as const })),
]);
