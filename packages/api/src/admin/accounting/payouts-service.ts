import { z } from "zod";

import { payoutDetailRow, payoutsRow } from "./payouts-rows";
import { NOT_FOUND, readFailureOf, refusalOf } from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { PayoutDetail, Payouts } from "./payouts-answer";
import type { AccountingContext } from "./service";
import type { Blocked, NotFound, Unavailable } from "./service-answers";

const PAGE = 50;

const changedRow = z.object({ outcome: z.literal("list_changed") });

const payoutIdSchema = z.string().regex(/^po_[A-Za-z0-9_]{1,250}$/u);

const payoutsQuerySchema = z
  .strictObject({
    legalEntityId: z.guid().optional(),
    beforeCreatedAt: z.iso.datetime({ offset: true }).optional(),
    beforePayoutId: payoutIdSchema.optional(),
  })
  .refine(
    ({ beforeCreatedAt, beforePayoutId }) =>
      (beforeCreatedAt === undefined) === (beforePayoutId === undefined),
  );

const payoutQuerySchema = z.strictObject({
  legalEntityId: z.guid().optional(),
  payoutId: payoutIdSchema,
  after: z
    .string()
    .regex(/^\d{1,9}\/txn_[A-Za-z0-9_]{1,250}$/u)
    .optional(),
});

export type PayoutsResult =
  | { readonly outcome: "found"; readonly payouts: Payouts }
  | Blocked
  | NotFound
  | Unavailable;

export type PayoutResult =
  | { readonly outcome: "found"; readonly detail: PayoutDetail }
  | { readonly outcome: "list_changed" }
  | Blocked
  | NotFound
  | Unavailable;

export function createPayoutsService(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async getPayouts(input: Json): Promise<PayoutsResult> {
      const query = payoutsQuerySchema.safeParse(input);

      if (!query.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_payouts", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: query.data.legalEntityId ?? null,
        p_before_created_at: query.data.beforeCreatedAt ?? null,
        p_before_payout_id: query.data.beforePayoutId ?? null,
        p_limit: PAGE,
      });

      if (error) {
        return readFailureOf(error);
      }

      const refusal = refusalOf(data);

      if (refusal) {
        return refusal;
      }

      const row = payoutsRow.safeParse(data);

      return row.success
        ? { outcome: "found", payouts: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async getPayout(input: Json): Promise<PayoutResult> {
      const query = payoutQuerySchema.safeParse(input);

      if (!query.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_payout", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: query.data.legalEntityId ?? null,
        p_payout_id: query.data.payoutId,
        p_after: query.data.after ?? null,
        p_limit: PAGE,
      });

      if (error) {
        return readFailureOf(error);
      }

      const refusal = refusalOf(data);

      if (refusal) {
        return refusal;
      }

      const changed = changedRow.safeParse(data);

      if (changed.success) {
        return changed.data;
      }

      const row = payoutDetailRow.safeParse(data);

      return row.success
        ? { outcome: "found", detail: row.data }
        : { outcome: "unavailable", cause: row.error };
    },
  };
}
