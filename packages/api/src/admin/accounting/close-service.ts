import { z } from "zod";

import { daySchema } from "./asked";
import { accountingCloseRow, closeRefusedRow } from "./close-rows";
import { periodChangedRow } from "./periods-rows";
import {
  NOT_FOUND,
  changeOf,
  commandOf,
  failureOf,
  readOf,
  scopeSchema,
} from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AccountingClose, CloseRefusal } from "./close-answer";
import type { PeriodChanged } from "./periods-answer";
import type { AccountingContext } from "./service";
import type { ChangeResult, FoundResult } from "./service-answers";

const closeScope = scopeSchema.extend({ periodStart: daySchema });

const closeCommand = z.strictObject({
  periodStart: daySchema,
  expectedRevision: z.number().int().nonnegative(),
  viewSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  confirmed: z.array(z.string().max(50)).max(20),
  cards: z.array(z.guid()).max(200),
  cardsText: z.string().max(50_000),
  exceptions: z
    .array(
      z.strictObject({ accountId: z.guid(), reason: z.string().max(5000) }),
    )
    .max(200)
    .default([]),
  reason: z.string().max(5000),
  commandId: z.guid(),
});

export function createCloseService(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async getClose(input: Json): Promise<FoundResult<AccountingClose>> {
      const scope = closeScope.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const answered = await database.rpc("read_accounting_close", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
        p_period_start: scope.data.periodStart,
      });

      return closeRefusedRow.safeParse(answered.data).success
        ? NOT_FOUND
        : readOf(answered, accountingCloseRow);
    },

    async closeMonth(
      input: Json,
    ): Promise<ChangeResult<PeriodChanged, CloseRefusal>> {
      const asked = commandOf(
        closeCommand,
        Object.keys(closeCommand.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc(
        "hard_close_accounting_period",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: asked.entity,
          p_period_start: command.periodStart,
          p_expected_revision: command.expectedRevision,
          p_view_sha256: command.viewSha256,
          p_attestation: {
            confirmed: command.confirmed,
            cards: command.cards,
            cards_text: command.cardsText,
            exceptions: command.exceptions.map(({ accountId, reason }) => ({
              account_id: accountId,
              reason,
            })),
          },
          p_reason: command.reason,
          p_command_id: command.commandId,
          p_correlation_id: context.correlationId,
        },
      );

      return error
        ? failureOf(error)
        : changeOf(data, closeRefusedRow, periodChangedRow);
    },
  };
}
