import { z } from "zod";

import { payoutReviewRow } from "./payout-releases-rows";
import { factIdsSchema, monthTreatmentSchema } from "./evidence-review-answer";
import { setupNotStartedRow } from "./policy-rows";
import {
  booksNotStartedRow,
  releaseBlockedRow,
  releaseCreatedRow,
  releaseRefusedRow,
} from "./releases-rows";
import {
  SETUP_NOT_STARTED,
  changeOf,
  commandOf,
  failureOf,
  readFailureOf,
  refusalOf,
} from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { PayoutReview } from "./payout-releases-answer";
import type { AccountingContext, CreateReleaseResult } from "./service";
import type { NotFound, PolicyBlocked, Unavailable } from "./service-answers";

export type PayoutReviewResult =
  | { readonly outcome: "found"; readonly review: PayoutReview }
  | { readonly outcome: "books_not_started" }
  | { readonly outcome: "invalid" }
  | PolicyBlocked
  | NotFound
  | Unavailable;

const reviewSchema = z.object({
  monthStart: z.iso.date().nullable(),
  after: z.guid().nullable(),
  treatment: monthTreatmentSchema,
});

const releaseSchema = z.object({
  factIds: factIdsSchema,
  treatment: monthTreatmentSchema,
  reviewSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  reason: z.string(),
  commandId: z.guid(),
});

export function createPayoutReleasesService(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async getReview(input: Json): Promise<PayoutReviewResult> {
      const asked = commandOf(
        reviewSchema,
        Object.keys(reviewSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { monthStart, after, treatment } = asked.command;

      const { data, error } = await database.rpc(
        "read_accounting_payout_review",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: asked.entity,
          p_month_start: monthStart,
          p_after_fact_id: after,
          p_treatment: treatment,
        },
      );

      if (error) {
        return readFailureOf(error);
      }

      const refusal = refusalOf(data);

      if (refusal) {
        return refusal;
      }

      if (setupNotStartedRow.safeParse(data).success) {
        return SETUP_NOT_STARTED;
      }

      if (booksNotStartedRow.safeParse(data).success) {
        return { outcome: "books_not_started" };
      }

      const row = payoutReviewRow.safeParse(data);

      return row.success
        ? { outcome: "found", review: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async createRelease(input: Json): Promise<CreateReleaseResult> {
      const asked = commandOf(
        releaseSchema,
        Object.keys(releaseSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("create_accounting_release", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_posted_gift_ids: null,
        p_review_sha256: command.reviewSha256,
        p_reason: command.reason,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
        p_payouts: { fact_ids: command.factIds, treatment: command.treatment },
      });

      if (error) {
        return failureOf(error);
      }

      const held = releaseBlockedRow.safeParse(data);

      return held.success
        ? held.data
        : changeOf(data, releaseRefusedRow, releaseCreatedRow);
    },
  };
}
