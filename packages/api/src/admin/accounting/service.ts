import { z } from "zod";

import { provesRollback } from "../../shared/command-outcome";
import {
  ACCOUNTING_AUTHORITIES,
  accountingBlockSchema,
  accountingSetupStartedSchema,
  accountingSourceSchema,
} from "./answer";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type {
  AccountingBlock,
  AccountingSetupStarted,
  ReadyForAccounting,
} from "./answer";

export interface AccountingContext {
  readonly tenantId: string;
  readonly correlationId: string;
}

type AccountingDatabase = Pick<RequestSessionClient, "rpc">;

type NotFound = { readonly outcome: "not_permitted_or_not_found" };

type SemanticConflict = { readonly outcome: "semantic_conflict" };

type Blocked = {
  readonly outcome: "blocked";
  readonly reason: AccountingBlock;
};

type Unavailable = { readonly outcome: "unavailable"; readonly cause: unknown };

type Unconfirmed = { readonly outcome: "unconfirmed"; readonly cause: unknown };

export type ReadyForAccountingResult =
  | { readonly outcome: "found"; readonly doorway: ReadyForAccounting }
  | Blocked
  | NotFound
  | Unavailable;

export type StartSetupResult =
  | AccountingSetupStarted
  | { readonly outcome: "stale"; readonly currentRevision: number }
  | SemanticConflict
  | { readonly outcome: "invalid" }
  | Blocked
  | NotFound
  | Unavailable
  | Unconfirmed;

const NOT_FOUND: NotFound = { outcome: "not_permitted_or_not_found" };

const scopeSchema = z.strictObject({ legalEntityId: z.guid().optional() });

const commandSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  commandId: z.uuid(),
});

const foundRow = z.object({
  outcome: z.literal("found"),
  legal_entity_id: z.string(),
  legal_entity_name: z.string(),
  revision: z.number(),
  started_at: z.string().nullable(),
  observed_at: z.string(),
  source_families: z.array(
    z
      .object({ source_family: z.string(), status: z.string() })
      .transform((row) => ({ source: row.source_family, status: row.status }))
      .pipe(accountingSourceSchema),
  ),
});

const startedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    revision: z.number(),
    started_at: z.string(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    revision: row.revision,
    startedAt: row.started_at,
  }))
  .pipe(accountingSetupStartedSchema);

const staleRow = z.object({
  outcome: z.literal("stale"),
  revision: z.number(),
});

const semanticConflictRow = z.object({
  outcome: z.literal("semantic_conflict"),
});

const blockedRow = z.object({ outcome: accountingBlockSchema });

const missingRow = z.object({ outcome: z.literal("not_found") });

function refusalOf(data: Json): Blocked | NotFound | null {
  const blocked = blockedRow.safeParse(data);

  if (blocked.success) {
    return { outcome: "blocked", reason: blocked.data.outcome };
  }

  return missingRow.safeParse(data).success ? NOT_FOUND : null;
}

export function createAccountingOperationsService(
  context: AccountingContext,
  database: AccountingDatabase,
) {
  return {
    async getReadyForAccounting(
      input: Json,
    ): Promise<ReadyForAccountingResult> {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_accounting_doorway", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
      });

      if (error) {
        return error.code === "42501" && !error.hint
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      const refusal = refusalOf(data);

      if (refusal) {
        return refusal;
      }

      const row = foundRow.safeParse(data);

      if (!row.success) {
        return { outcome: "unavailable", cause: row.error };
      }

      return {
        outcome: "found",
        doorway: {
          view: "ready_for_accounting",
          legalEntity: {
            id: row.data.legal_entity_id,
            name: row.data.legal_entity_name,
          },
          setup: {
            status: row.data.revision === 0 ? "not_started" : "started",
            revision: row.data.revision,
            startedAt: row.data.started_at,
          },
          freshness: {
            observedAt: row.data.observed_at,
            basis: "projection",
          },
          authorities: ACCOUNTING_AUTHORITIES.map((entry) => ({ ...entry })),
          sources: row.data.source_families,
        },
      };
    },

    async startSetup(input: Json): Promise<StartSetupResult> {
      const body = z.record(z.string(), z.unknown()).safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const { expectedRevision, commandId, ...rest } = body.data;
      const scope = scopeSchema.safeParse(rest);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const command = commandSchema.safeParse({ expectedRevision, commandId });

      if (!command.success) {
        return { outcome: "invalid" };
      }

      const { data, error } = await database.rpc("start_accounting_setup", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
        p_expected_revision: command.data.expectedRevision,
        p_command_id: command.data.commandId,
        p_correlation_id: context.correlationId,
      });

      if (error) {
        if (error.code === "42501" && !error.hint) {
          return NOT_FOUND;
        }

        return provesRollback(error.code)
          ? { outcome: "unavailable", cause: error }
          : { outcome: "unconfirmed", cause: error };
      }

      const refusal = refusalOf(data);

      if (refusal) {
        return refusal;
      }

      const stale = staleRow.safeParse(data);

      if (stale.success) {
        return { outcome: "stale", currentRevision: stale.data.revision };
      }

      if (semanticConflictRow.safeParse(data).success) {
        return { outcome: "semantic_conflict" };
      }

      const started = startedRow.safeParse(data);

      return started.success
        ? started.data
        : { outcome: "unconfirmed", cause: started.error };
    },
  };
}

export type AccountingOperationsService = ReturnType<
  typeof createAccountingOperationsService
>;
