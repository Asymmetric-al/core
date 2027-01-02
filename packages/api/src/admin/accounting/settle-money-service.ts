import { z } from "zod";

import { booksStaleRow } from "./books-rows";
import { foundIn } from "./reconciliation-service";
import {
  booksNotStartedRow,
  releaseBlockedRow,
  releaseCreatedRow,
} from "./releases-rows";
import {
  NOT_FOUND,
  changeOf,
  commandOf,
  failureOf,
  readFailureOf,
  readOf,
  scopeSchema,
} from "./service-answers";
import { askedMoneySchema, moneyArgument } from "./settle-money-answer";
import {
  moneyNotPostedRow,
  moneyPreviewRow,
  moneyToSettleRow,
} from "./settle-money-rows";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { ReadResult } from "./reconciliation-service";
import type { ReleaseBlock, ReleaseCreated } from "./releases-answer";
import type { AccountingContext } from "./service";
import type { ChangeResult, FoundResult } from "./service-answers";
import type {
  MoneyNotPosted,
  MoneyPreview,
  MoneyToSettle,
} from "./settle-money-answer";

const previewCommandSchema = z.object({ money: askedMoneySchema });

const postCommandSchema = previewCommandSchema.extend({
  previewSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  reason: z.string(),
  commandId: z.guid(),
});

const STALE = { outcome: "stale" } as const;

const changedRow = z.union([booksStaleRow, booksNotStartedRow]);

const isChanged = (data: Json) => changedRow.safeParse(data).success;

export type MoneyPreviewResult =
  | FoundResult<MoneyPreview>
  | typeof STALE
  | { readonly outcome: "invalid" };

export function createSettleMoneyService(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async read(input: Json): Promise<ReadResult<MoneyToSettle>> {
      const query = scopeSchema.safeParse(input);

      if (!query.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_money_to_settle", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: query.data.legalEntityId ?? null,
      });

      return error ? readFailureOf(error) : foundIn(data, moneyToSettleRow);
    },

    async preview(input: Json): Promise<MoneyPreviewResult> {
      const asked = commandOf(
        previewCommandSchema,
        Object.keys(previewCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const answer = await database.rpc("preview_settled_money", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_money: moneyArgument(asked.command.money),
      });

      return isChanged(answer.data) ? STALE : readOf(answer, moneyPreviewRow);
    },

    async post(
      input: Json,
    ): Promise<ChangeResult<ReleaseCreated, MoneyNotPosted, ReleaseBlock>> {
      const asked = commandOf(
        postCommandSchema,
        Object.keys(postCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("settle_processor_money", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_money: moneyArgument(command.money),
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
        : changeOf(data, moneyNotPostedRow, releaseCreatedRow);
    },
  };
}
