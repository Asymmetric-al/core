import { z } from "zod";

import { provesRollback } from "../../shared/command-outcome";
import { missingRow } from "../support-assignment-rows";
import {
  correctionReceiptSchema,
  openingCorrectionsSchema,
  reviewedDigest,
} from "./answer";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { FieldAccountsContext } from "../service";

const scope = z.strictObject({
  legalEntityId: z.guid(),
  currency: z.string().regex(/^[a-z]{3}$/u),
});

const page = scope.extend({ after: z.guid().nullish() });

const proposal = scope.extend({
  giftId: z.guid(),
  reviewedSha256: reviewedDigest,
  commandId: z.guid(),
});

const readRow = z.union([openingCorrectionsSchema, missingRow]);

const savedRow = z.union([
  correctionReceiptSchema,
  missingRow,
  z.strictObject({ outcome: z.enum(["stale", "semantic_conflict"]) }),
]);

const denied = { outcome: "not_permitted_or_not_found" } as const;

const unavailable = (cause: unknown) =>
  ({ outcome: "unavailable", cause }) as const;

const unconfirmed = (cause: unknown) =>
  ({ outcome: "unconfirmed", cause }) as const;

export function openingCorrectionOperations(
  context: FieldAccountsContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async readOpeningCorrections(input: Json) {
      const request = page.safeParse(input);

      if (!request.success) {
        return denied;
      }

      const { data, error } = await database.rpc(
        "read_field_account_opening_corrections",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: request.data.legalEntityId,
          p_currency: request.data.currency,
          p_after_id: request.data.after ?? null,
        },
      );

      if (error) {
        return error.code === "42501" && !error.hint
          ? denied
          : unavailable(error);
      }

      const result = readRow.safeParse(data);

      return result.success ? result.data : unavailable(result.error);
    },
    async correctOpening(input: Json) {
      const request = proposal.safeParse(input);

      if (!request.success) {
        return { outcome: "invalid" } as const;
      }

      const { data, error } = await database.rpc(
        "correct_field_account_opening",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: request.data.legalEntityId,
          p_currency: request.data.currency,
          p_gift_id: request.data.giftId,
          p_reviewed_sha256: request.data.reviewedSha256,
          p_command_id: request.data.commandId,
          p_correlation_id: context.correlationId,
        },
      );

      if (error) {
        if (error.code === "42501" && !error.hint) {
          return denied;
        }

        return provesRollback(error.code)
          ? unavailable(error)
          : unconfirmed(error);
      }

      const result = savedRow.safeParse(data);

      return result.success ? result.data : unconfirmed(result.error);
    },
  };
}
