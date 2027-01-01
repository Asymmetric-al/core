import { z } from "zod";

import { provesRollback } from "../../shared/command-outcome";
import { missingRow } from "../support-assignment-rows";
import {
  profileSchema,
  publicationSavedSchema,
  publicationSchema,
} from "./answer";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { FieldAccountsContext } from "../service";

const denied = { outcome: "not_permitted_or_not_found" } as const;

const commandSchema = z.strictObject({
  expectedVersion: z.int().nonnegative(),
  profile: profileSchema,
  commandId: z.guid(),
});

const scopeSchema = z.strictObject({ legalEntityId: z.guid() });

const saveRow = z.union([
  publicationSavedSchema,
  missingRow,
  z.object({ outcome: z.literal("semantic_conflict") }),
  z.object({ outcome: z.literal("stale") }),
]);

const unavailable = (cause: unknown) =>
  ({ outcome: "unavailable", cause }) as const;

const unconfirmed = (cause: unknown) =>
  ({ outcome: "unconfirmed", cause }) as const;

export function publicationOperations(
  context: FieldAccountsContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async readPublication() {
      const { data, error } = await database.rpc(
        "read_field_account_publication",
        { p_tenant_id: context.tenantId },
      );

      if (error) {
        return error.code === "42501" && !error.hint
          ? denied
          : unavailable(error);
      }

      if (missingRow.safeParse(data).success) {
        return denied;
      }

      const result = publicationSchema.safeParse(data);

      return result.success ? result.data : unavailable(result.error);
    },
    async savePublication(input: Json) {
      const body = z.record(z.string(), z.unknown()).safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" } as const;
      }

      const { expectedVersion, profile, commandId, ...scope } = body.data;
      const entity = scopeSchema.safeParse(scope);

      if (!entity.success) {
        return denied;
      }

      const command = commandSchema.safeParse({
        expectedVersion,
        profile,
        commandId,
      });

      if (!command.success) {
        return { outcome: "invalid" } as const;
      }

      const { data, error } = await database.rpc(
        "save_field_account_publication",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: entity.data.legalEntityId,
          p_expected_version: command.data.expectedVersion,
          p_profile: command.data.profile,
          p_command_id: command.data.commandId,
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

      const result = saveRow.safeParse(data);

      return result.success ? result.data : unconfirmed(result.error);
    },
  };
}
