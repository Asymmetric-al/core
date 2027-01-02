import { z } from "zod";

import { provesRollback } from "../../shared/command-outcome";
import { missingRow } from "../support-assignment-rows";
import {
  causesSchema,
  openingShadowProgressSchema,
  openingShadowSchema,
  openingShadowStartedSchema,
} from "./answer";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { FieldAccountsContext } from "../service";

const denied = { outcome: "not_permitted_or_not_found" } as const;

const invalid = { outcome: "invalid" } as const;

const currencySchema = z.string().regex(/^[a-z]{3}$/u);

const readScopeSchema = z.strictObject({
  legalEntityId: z.guid(),
  currency: currencySchema,
  after: z.guid().nullish(),
});

const startScopeSchema = z.strictObject({
  legalEntityId: z.guid(),
  manifestId: z.guid(),
});

const startCommandSchema = z.strictObject({
  currency: currencySchema,
  expectedVersion: z.int().nonnegative(),
  commandId: z.guid(),
});

const continueScopeSchema = z.strictObject({
  legalEntityId: z.guid(),
  shadowId: z.guid(),
});

const continueCommandSchema = z.strictObject({ currency: currencySchema });

const bodySchema = z.record(z.string(), z.unknown());

const startedRow = z.union([
  openingShadowStartedSchema,
  z.strictObject({ outcome: z.enum(["stale", "semantic_conflict"]) }),
  z.strictObject({ outcome: z.literal("blocked"), causes: causesSchema }),
  missingRow,
]);

const progressRow = z.union([openingShadowProgressSchema, missingRow]);

const readRow = z.union([openingShadowSchema, missingRow]);

type RpcError = { readonly code: string; readonly hint: string };

const isRefused = (error: RpcError) => error.code === "42501" && !error.hint;

const unavailable = (cause: unknown) =>
  ({ outcome: "unavailable", cause }) as const;

const unconfirmed = (cause: unknown) =>
  ({ outcome: "unconfirmed", cause }) as const;

function failedCommand(error: RpcError) {
  if (isRefused(error)) {
    return denied;
  }

  return provesRollback(error.code) ? unavailable(error) : unconfirmed(error);
}

export function openingShadowOperations(
  context: FieldAccountsContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async readOpeningShadow(input: Json) {
      const scope = readScopeSchema.safeParse(input);

      if (!scope.success) {
        return denied;
      }

      const { data, error } = await database.rpc(
        "read_field_account_opening_shadow",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: scope.data.legalEntityId,
          p_currency: scope.data.currency,
          p_after_id: scope.data.after ?? null,
        },
      );

      if (error) {
        return isRefused(error) ? denied : unavailable(error);
      }

      const result = readRow.safeParse(data);

      return result.success ? result.data : unavailable(result.error);
    },
    async startOpeningShadow(input: Json) {
      const body = bodySchema.safeParse(input);

      if (!body.success) {
        return invalid;
      }

      const { currency, expectedVersion, commandId, ...rest } = body.data;
      const scope = startScopeSchema.safeParse(rest);

      if (!scope.success) {
        return denied;
      }

      const command = startCommandSchema.safeParse({
        currency,
        expectedVersion,
        commandId,
      });

      if (!command.success) {
        return invalid;
      }

      const { data, error } = await database.rpc(
        "start_field_account_opening_shadow",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: scope.data.legalEntityId,
          p_currency: command.data.currency,
          p_manifest_id: scope.data.manifestId,
          p_expected_version: command.data.expectedVersion,
          p_command_id: command.data.commandId,
          p_correlation_id: context.correlationId,
        },
      );

      if (error) {
        return failedCommand(error);
      }

      const result = startedRow.safeParse(data);

      return result.success ? result.data : unconfirmed(result.error);
    },
    async continueOpeningShadow(input: Json) {
      const body = bodySchema.safeParse(input);

      if (!body.success) {
        return invalid;
      }

      const { currency, ...rest } = body.data;
      const scope = continueScopeSchema.safeParse(rest);

      if (!scope.success) {
        return denied;
      }

      const command = continueCommandSchema.safeParse({ currency });

      if (!command.success) {
        return invalid;
      }

      const { data, error } = await database.rpc(
        "continue_field_account_opening_shadow",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: scope.data.legalEntityId,
          p_currency: command.data.currency,
          p_shadow_id: scope.data.shadowId,
          p_correlation_id: context.correlationId,
        },
      );

      if (error) {
        return failedCommand(error);
      }

      const result = progressRow.safeParse(data);

      return result.success ? result.data : unconfirmed(result.error);
    },
  };
}
