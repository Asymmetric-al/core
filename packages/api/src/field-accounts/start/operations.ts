import { z } from "zod";

import { provesRollback } from "../../shared/command-outcome";
import { missingRow } from "../support-assignment-rows";
import {
  startFoundSchema,
  startRecordedSchema,
  startBlockedSchema,
} from "./answer";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { FieldAccountsContext } from "../service";

const denied = { outcome: "not_permitted_or_not_found" } as const;

const invalid = { outcome: "invalid" } as const;

const scopeSchema = z.strictObject({
  legalEntityId: z.guid(),
  currency: z.string().regex(/^[a-z]{3}$/u),
  commandId: z.guid(),
});

const commandSchema = scopeSchema.extend({
  readinessId: z.guid(),
  readinessSha256: z.string().regex(/^[a-f0-9]{64}$/u),
});

const startedRow = z.union([
  startRecordedSchema,
  startBlockedSchema,
  z.strictObject({ outcome: z.enum(["semantic_conflict", "already_started"]) }),
  missingRow,
]);

const unconfirmed = (cause: unknown) =>
  ({ outcome: "unconfirmed", cause }) as const;

const foundRow = z.union([startFoundSchema, missingRow]);

const unavailable = (cause: unknown) =>
  ({ outcome: "unavailable", cause }) as const;

export function startOperations(
  context: FieldAccountsContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async startFieldAccounts(input: Json) {
      const command = commandSchema.safeParse(input);

      if (!command.success) {
        return invalid;
      }

      const { data, error } = await database.rpc("start_field_accounts", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: command.data.legalEntityId,
        p_currency: command.data.currency,
        p_readiness_id: command.data.readinessId,
        p_readiness_sha256: command.data.readinessSha256,
        p_command_id: command.data.commandId,
        p_correlation_id: context.correlationId,
      });

      if (error) {
        if (error.code === "42501" && !error.hint) {
          return denied;
        }

        return provesRollback(error.code)
          ? unavailable(error)
          : unconfirmed(error);
      }

      const result = startedRow.safeParse(data);

      return result.success ? result.data : unconfirmed(result.error);
    },
    async readFieldAccountStart(input: Json) {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return invalid;
      }

      const { data, error } = await database.rpc("read_field_account_start", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId,
        p_currency: scope.data.currency,
        p_command_id: scope.data.commandId,
      });

      if (error) {
        return error.code === "42501" && !error.hint
          ? denied
          : unavailable(error);
      }

      const result = foundRow.safeParse(data);

      return result.success ? result.data : unavailable(result.error);
    },
  };
}
