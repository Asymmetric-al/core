import { z } from "zod";

import { askedPayoutSchema, payoutArgument } from "./payouts-by-hand-answer";
import { payoutNotPostedRow, payoutPreviewRow } from "./payouts-by-hand-rows";
import {
  booksNotStartedRow,
  releaseBlockedRow,
  releaseCreatedRow,
} from "./releases-rows";
import { booksStaleRow } from "./books-rows";
import { changeOf, commandOf, failureOf, readOf } from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { ByHandRefusal, PayoutPreview } from "./payouts-by-hand-answer";
import type { ReleaseBlock, ReleaseCreated } from "./releases-answer";
import type { AccountingContext } from "./service";
import type { ChangeResult, FoundResult } from "./service-answers";

const previewCommandSchema = z.object({ payout: askedPayoutSchema });

const postCommandSchema = previewCommandSchema.extend({
  previewSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  reason: z.string(),
  commandId: z.guid(),
});

const STALE = { outcome: "stale" } as const;

const changedRow = z.union([booksStaleRow, booksNotStartedRow]);

const isChanged = (data: Json) => changedRow.safeParse(data).success;

export type PayoutPreviewResult =
  | FoundResult<PayoutPreview>
  | typeof STALE
  | { readonly outcome: "invalid" };

export function createPayoutsByHandService(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async preview(input: Json): Promise<PayoutPreviewResult> {
      const asked = commandOf(
        previewCommandSchema,
        Object.keys(previewCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const answer = await database.rpc("preview_settled_payout", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_payout: payoutArgument(asked.command.payout),
      });

      return isChanged(answer.data) ? STALE : readOf(answer, payoutPreviewRow);
    },

    async post(
      input: Json,
    ): Promise<ChangeResult<ReleaseCreated, ByHandRefusal, ReleaseBlock>> {
      const asked = commandOf(
        postCommandSchema,
        Object.keys(postCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("settle_payout", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_payout: payoutArgument(command.payout),
        p_review_sha256: command.previewSha256,
        p_reason: command.reason,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      if (error) {
        return failureOf(error);
      }

      if (isChanged(data)) {
        return STALE;
      }

      const held = releaseBlockedRow.safeParse(data);

      return held.success
        ? held.data
        : changeOf(data, payoutNotPostedRow, releaseCreatedRow);
    },
  };
}
