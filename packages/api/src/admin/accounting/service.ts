import { z } from "zod";

import { provesRollback } from "../../shared/command-outcome";
import {
  ACCOUNTING_AUTHORITIES,
  accountingBlockSchema,
  accountingSetupStartedSchema,
  accountingSourceSchema,
  POLICY_CONTRACT_VERSION,
  POLICY_SOURCE,
  policyChoicesSchema,
} from "./answer";
import {
  choicesArgument,
  policyConfirmedRow,
  policyRefusedRow,
  policyStaleRow,
  postingSetupRow,
  setupNotStartedRow,
} from "./policy-rows";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type {
  AccountingBlock,
  AccountingSetupStarted,
  PolicyBlock,
  PolicyConfirmed,
  PolicyRefusal,
  PostingSetup,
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

type PolicyBlocked = {
  readonly outcome: "blocked";
  readonly reason: PolicyBlock;
};

export type PostingSetupResult =
  | { readonly outcome: "found"; readonly setup: PostingSetup }
  | PolicyBlocked
  | NotFound
  | { readonly outcome: "invalid" }
  | Unavailable;

export type ConfirmPolicyResult =
  | PolicyConfirmed
  | { readonly outcome: "stale"; readonly currentVersion: number }
  | SemanticConflict
  | { readonly outcome: "invalid"; readonly reason?: PolicyRefusal }
  | PolicyBlocked
  | NotFound
  | Unavailable
  | Unconfirmed;

const SETUP_NOT_STARTED: PolicyBlocked = {
  outcome: "blocked",
  reason: "setup_not_started",
};

const NOT_FOUND: NotFound = { outcome: "not_permitted_or_not_found" };

const scopeSchema = z.strictObject({ legalEntityId: z.guid().optional() });

const commandSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  commandId: z.uuid(),
});

const policyCommandSchema = z.object({
  choices: policyChoicesSchema,
  expectedVersion: z.number().int().nonnegative(),
  contentSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  accepted: z.boolean(),
  reason: z.string().nullable(),
  commandId: z.uuid(),
});

const recordSchema = z.record(z.string(), z.unknown());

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

function failureOf(error: {
  code: string;
  hint: string;
}): NotFound | Unavailable | Unconfirmed {
  if (error.code === "42501" && !error.hint) {
    return NOT_FOUND;
  }

  return provesRollback(error.code)
    ? { outcome: "unavailable", cause: error }
    : { outcome: "unconfirmed", cause: error };
}

function confirmationOf(data: Json): ConfirmPolicyResult {
  const refusal = refusalOf(data);

  if (refusal) {
    return refusal;
  }

  if (setupNotStartedRow.safeParse(data).success) {
    return SETUP_NOT_STARTED;
  }

  if (semanticConflictRow.safeParse(data).success) {
    return { outcome: "semantic_conflict" };
  }

  const stale = policyStaleRow.safeParse(data);

  if (stale.success) {
    return { outcome: "stale", currentVersion: stale.data.version };
  }

  const refused = policyRefusedRow.safeParse(data);

  if (refused.success) {
    return { outcome: "invalid", reason: refused.data.reason };
  }

  const confirmed = policyConfirmedRow.safeParse(data);

  return confirmed.success
    ? confirmed.data
    : { outcome: "unconfirmed", cause: confirmed.error };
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
      const body = recordSchema.safeParse(input);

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
        return failureOf(error);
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

    async getPostingSetup(input: Json): Promise<PostingSetupResult> {
      const query = recordSchema.safeParse(input);

      if (!query.success) {
        return NOT_FOUND;
      }

      const { refunds, lostDisputes, ...rest } = query.data;
      const scope = scopeSchema.safeParse(rest);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const asked = refunds !== undefined || lostDisputes !== undefined;
      const choices = policyChoicesSchema.safeParse({ refunds, lostDisputes });

      if (asked && !choices.success) {
        return { outcome: "invalid" };
      }

      const { data, error } = await database.rpc("read_accounting_policy", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
        p_source_family: POLICY_SOURCE,
        p_contract_version: POLICY_CONTRACT_VERSION,
        p_choices: choices.success ? choicesArgument(choices.data) : null,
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

      if (setupNotStartedRow.safeParse(data).success) {
        return SETUP_NOT_STARTED;
      }

      const row = postingSetupRow.safeParse(data);

      return row.success
        ? { outcome: "found", setup: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async confirmPolicy(input: Json): Promise<ConfirmPolicyResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const {
        choices,
        expectedVersion,
        contentSha256,
        accepted,
        reason,
        commandId,
        ...rest
      } = body.data;

      const scope = scopeSchema.safeParse(rest);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const command = policyCommandSchema.safeParse({
        choices,
        expectedVersion,
        contentSha256,
        accepted,
        reason,
        commandId,
      });

      if (!command.success) {
        return { outcome: "invalid" };
      }

      const { data, error } = await database.rpc("confirm_accounting_policy", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
        p_source_family: POLICY_SOURCE,
        p_contract_version: POLICY_CONTRACT_VERSION,
        p_choices: choicesArgument(command.data.choices),
        p_expected_version: command.data.expectedVersion,
        p_content_sha256: command.data.contentSha256,
        p_accepted: command.data.accepted,
        p_reason: command.data.reason,
        p_command_id: command.data.commandId,
        p_correlation_id: context.correlationId,
      });

      if (error) {
        return failureOf(error);
      }

      return confirmationOf(data);
    },
  };
}

export type AccountingOperationsService = ReturnType<
  typeof createAccountingOperationsService
>;
