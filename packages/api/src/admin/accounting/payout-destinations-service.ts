import { z } from "zod";

import {
  destinationLinkedRow,
  destinationRefusedRow,
  payoutDestinationsRow,
} from "./payout-destinations-rows";
import { foundIn } from "./reconciliation-service";
import {
  NOT_FOUND,
  changeOf,
  commandOf,
  failureOf,
  readFailureOf,
  scopeSchema,
} from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type {
  DestinationLinked,
  DestinationRefusal,
  PayoutDestinations,
} from "./payout-destinations-answer";
import type { ReadResult } from "./reconciliation-service";
import type { AccountingContext } from "./service";
import type { ChangeResult } from "./service-answers";

const linkCommand = z.strictObject({
  settlementAccountId: z.guid(),
  destinationId: z.string().regex(/^[A-Za-z0-9_]{1,255}$/u),
  bankAccountId: z.guid().nullable(),
  reason: z.string().max(5000).nullable(),
  expectedRevision: z.number().int().nonnegative(),
  commandId: z.guid(),
});

export function createPayoutDestinationsService(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  const scopeOf = (entity: string | null) => ({
    p_tenant_id: context.tenantId,
    p_legal_entity_id: entity,
  });

  return {
    async getDestinations(
      input: Json,
    ): Promise<ReadResult<PayoutDestinations>> {
      const query = scopeSchema.safeParse(input);

      if (!query.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc(
        "read_payout_destinations",
        scopeOf(query.data.legalEntityId ?? null),
      );

      return error
        ? readFailureOf(error)
        : foundIn(data, payoutDestinationsRow);
    },

    async link(
      input: Json,
    ): Promise<ChangeResult<DestinationLinked, DestinationRefusal>> {
      const asked = commandOf(
        linkCommand,
        Object.keys(linkCommand.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("link_payout_destination", {
        ...scopeOf(asked.entity),
        p_settlement_account_id: command.settlementAccountId,
        p_destination_id: command.destinationId,
        p_bank_account_id: command.bankAccountId,
        p_reason: command.reason,
        p_expected_revision: command.expectedRevision,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, destinationRefusedRow, destinationLinkedRow);
    },
  };
}
