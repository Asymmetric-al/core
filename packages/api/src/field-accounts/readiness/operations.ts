import { z } from "zod";

import { provesRollback } from "../../shared/command-outcome";
import { missingRow } from "../support-assignment-rows";
import { objections, preparedReadinessSchema, readinessSchema } from "./answer";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { FieldAccountsContext } from "../service";

const scope = z.strictObject({
  legalEntityId: z.guid(),
  currency: z.string().regex(/^[a-z]{3}$/u),
});

const command = scope.extend({
  manifestId: z.guid(),
  shadowId: z.guid(),
  expectedVersion: z.int().nonnegative(),
  commandId: z.guid(),
});

const readRow = z.union([readinessSchema, missingRow]);

const preparedRow = z.union([
  preparedReadinessSchema,
  missingRow,
  z.strictObject({ outcome: z.enum(["stale", "semantic_conflict"]) }),
  z.strictObject({ outcome: z.literal("blocked"), causes: objections }),
]);

const denied = { outcome: "not_permitted_or_not_found" } as const;

const unavailable = (cause: unknown) =>
  ({ outcome: "unavailable", cause }) as const;

const unconfirmed = (cause: unknown) =>
  ({ outcome: "unconfirmed", cause }) as const;

export function readinessOperations(
  context: FieldAccountsContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async readReadiness(input: Json) {
      const parsed = scope.safeParse(input);

      if (!parsed.success) {
        return denied;
      }

      const { data, error } = await database.rpc(
        "read_field_account_readiness",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: parsed.data.legalEntityId,
          p_currency: parsed.data.currency,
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
    async prepareReadiness(input: Json) {
      const parsed = command.safeParse(input);

      if (!parsed.success) {
        return { outcome: "invalid" } as const;
      }

      const body = parsed.data;

      const { data, error } = await database.rpc(
        "prepare_field_account_readiness",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: body.legalEntityId,
          p_currency: body.currency,
          p_manifest_id: body.manifestId,
          p_shadow_id: body.shadowId,
          p_expected_version: body.expectedVersion,
          p_command_id: body.commandId,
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

      const result = preparedRow.safeParse(data);

      return result.success ? result.data : unconfirmed(result.error);
    },
  };
}
