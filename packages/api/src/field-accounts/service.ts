import { z } from "zod";

import { fieldAccountsBlockSchema } from "./answer";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../shared/request-session-client";
import type { FieldAccountsBlock, FieldAccountsDoorway } from "./answer";

export interface FieldAccountsContext {
  readonly tenantId: string;
}

type FieldAccountsDatabase = Pick<RequestSessionClient, "rpc">;

export type FieldAccountsDoorwayResult =
  | { readonly outcome: "found"; readonly doorway: FieldAccountsDoorway }
  | { readonly outcome: "blocked"; readonly reason: FieldAccountsBlock }
  | { readonly outcome: "not_permitted_or_not_found" }
  | { readonly outcome: "unavailable"; readonly cause: unknown };

const NOT_FOUND = { outcome: "not_permitted_or_not_found" } as const;

const scopeSchema = z.strictObject({ legalEntityId: z.guid().optional() });

const doorwayRow = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("found"),
    status: z.literal("not_started"),
    legal_entity_id: z.string(),
    legal_entity_name: z.string(),
    observed_at: z.string(),
  }),
  z.object({ outcome: fieldAccountsBlockSchema }),
  z.object({ outcome: z.literal("not_found") }),
]);

export function createFieldAccountOperationsService(
  context: FieldAccountsContext,
  database: FieldAccountsDatabase,
) {
  return {
    async getDoorway(input: Json): Promise<FieldAccountsDoorwayResult> {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc(
        "read_field_accounts_doorway",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: scope.data.legalEntityId ?? null,
        },
      );

      if (error) {
        return error.code === "42501" && !error.hint
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      const row = doorwayRow.safeParse(data);

      if (!row.success) {
        return { outcome: "unavailable", cause: row.error };
      }

      if (row.data.outcome === "not_found") {
        return NOT_FOUND;
      }

      if (row.data.outcome !== "found") {
        return { outcome: "blocked", reason: row.data.outcome };
      }

      return {
        outcome: "found",
        doorway: {
          status: row.data.status,
          legalEntity: {
            id: row.data.legal_entity_id,
            name: row.data.legal_entity_name,
          },
          observedAt: row.data.observed_at,
        },
      };
    },
  };
}

export type FieldAccountOperationsService = ReturnType<
  typeof createFieldAccountOperationsService
>;
