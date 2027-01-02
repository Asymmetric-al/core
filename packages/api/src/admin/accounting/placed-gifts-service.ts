import { z } from "zod";

import { PLACED_GIFTS_LIMIT, placedGiftKeySchema } from "./placed-gifts-answer";
import {
  placedGiftsDecidedRow,
  placedGiftsRefusedRow,
  placedGiftsRow,
} from "./placed-gifts-rows";
import {
  NOT_FOUND,
  changeOf,
  commandOf,
  failureOf,
  readOf,
  scopeSchema,
} from "./service-answers";
import { endsAsRestricted, termsChoicesWithEndSchema } from "./terms-answer";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { PlacedGifts, PlacedGiftsDecided } from "./placed-gifts-answer";
import type { AccountingContext } from "./service";
import type { ChangeResult, FoundResult } from "./service-answers";
import type { TermsRefusal } from "./terms-answer";

const placedGiftsQuery = scopeSchema.extend({
  fundId: z.guid().optional(),
  toward: z.literal("missionaries").optional(),
  skip: z
    .string()
    .regex(/^\d{1,9}$/u)
    .transform(Number)
    .optional(),
});

const placedGiftsCommand = termsChoicesWithEndSchema
  .extend({
    fundId: z.guid(),
    lines: z
      .array(
        z.strictObject({
          termsKey: placedGiftKeySchema,
          expectedVersion: z.number().int().nonnegative(),
        }),
      )
      .min(1)
      .max(PLACED_GIFTS_LIMIT),
    reason: z.string(),
    commandId: z.guid(),
  })
  .refine(endsAsRestricted)
  .refine(
    ({ lines }) =>
      new Set(lines.map(({ termsKey }) => termsKey)).size === lines.length,
  );

export function createPlacedGiftsService(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async getPlacedGifts(input: Json): Promise<FoundResult<PlacedGifts>> {
      const query = placedGiftsQuery.safeParse(input);

      if (!query.success) {
        return NOT_FOUND;
      }

      return readOf(
        await database.rpc("read_accounting_placed_gifts", {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: query.data.legalEntityId ?? null,
          p_fund_id: query.data.fundId ?? null,
          p_toward_missionaries: query.data.toward !== undefined,
          p_skip: query.data.skip ?? 0,
        }),
        placedGiftsRow,
      );
    },

    async decidePlacedGifts(
      input: Json,
    ): Promise<ChangeResult<PlacedGiftsDecided, TermsRefusal>> {
      const asked = commandOf(
        placedGiftsCommand,
        Object.keys(placedGiftsCommand.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc(
        "decide_accounting_placed_gifts",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: asked.entity,
          p_fund_id: command.fundId,
          p_lines: command.lines.map(({ termsKey, expectedVersion }) => ({
            terms_key: termsKey,
            expected_version: expectedVersion,
          })),
          p_donor_restriction: command.donorRestriction,
          p_support_condition: command.supportCondition,
          p_held_as: command.heldAs,
          p_reason: command.reason,
          p_command_id: command.commandId,
          p_correlation_id: context.correlationId,
          p_ends_by: command.endsBy,
          p_ends_on: command.endsOn,
        },
      );

      return error
        ? failureOf(error)
        : changeOf(data, placedGiftsRefusedRow, placedGiftsDecidedRow);
    },
  };
}
