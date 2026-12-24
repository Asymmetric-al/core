import { z } from "zod";

import { BANK_AMOUNT_LIMIT } from "./bank-answer";
import {
  bankAccountAddedRow,
  bankEvidenceChangedRow,
  bankEvidenceRow,
  bankRefusedRow,
  bankStatementWithdrawnRow,
} from "./bank-rows";
import {
  NOT_FOUND,
  changeOf,
  commandOf,
  failureOf,
  refusalOf,
} from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type {
  BankAccountAdded,
  BankEvidence,
  BankEvidenceChanged,
  BankRefusal,
  BankStatementWithdrawn,
} from "./bank-answer";
import type { AccountingContext } from "./service";
import type {
  Blocked,
  ChangeResult,
  NotFound,
  Unavailable,
} from "./service-answers";

export type BankDatabase = Pick<RequestSessionClient, "rpc">;

export type BankEvidenceResult =
  | { readonly outcome: "found"; readonly evidence: BankEvidence }
  | Blocked
  | NotFound
  | Unavailable;

const PAGE = 50;

const evidenceQuerySchema = z
  .strictObject({
    legalEntityId: z.guid().optional(),
    bankAccountId: z.guid().optional(),
    statementId: z.guid().optional(),
    earlier: z.literal("shown").optional(),
    beforeDate: z.iso.date().optional(),
    beforeId: z.guid().optional(),
  })
  .refine(
    ({ beforeDate, beforeId }) =>
      (beforeDate === undefined) === (beforeId === undefined),
  );

const accountCommandSchema = z.strictObject({
  label: z.string().max(1000),
  last4: z.string().max(100).nullable(),
  currency: z.string().max(10),
  commandId: z.uuid(),
});

const statementWithdrawalSchema = z.strictObject({
  statementId: z.guid(),
  reason: z.string().max(5000),
  commandId: z.uuid(),
});

const confirmationSchema = z.strictObject({
  bankAccountId: z.guid(),
  bankDate: z.iso.date().nullable(),
  direction: z.enum(["money_in", "money_out"]).nullable(),
  amountMinor: z.number().int().nonnegative().max(BANK_AMOUNT_LIMIT),
  explanation: z.string().max(5000),
  replacesObservationId: z.guid().nullable(),
  commandId: z.uuid(),
});

const evidenceWithdrawalSchema = z.strictObject({
  observationId: z.guid(),
  reason: z.string().max(5000),
  commandId: z.uuid(),
});

export const namesOf = (schema: z.ZodObject) => Object.keys(schema.shape);

export async function readBankEvidence(
  context: AccountingContext,
  database: BankDatabase,
  asked: Omit<z.infer<typeof evidenceQuerySchema>, "legalEntityId">,
  entity: string | null,
  limit: number,
): Promise<BankEvidenceResult> {
  const { data, error } = await database.rpc("read_bank_evidence", {
    p_tenant_id: context.tenantId,
    p_legal_entity_id: entity,
    p_bank_account_id: asked.bankAccountId ?? null,
    p_statement_id: asked.statementId ?? null,
    p_with_earlier: asked.earlier === "shown",
    p_before_date: asked.beforeDate ?? null,
    p_before_observation_id: asked.beforeId ?? null,
    p_limit: limit,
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

  const row = bankEvidenceRow.safeParse(data);

  return row.success
    ? { outcome: "found", evidence: row.data }
    : { outcome: "unavailable", cause: row.error };
}

export function createBankEvidenceService(
  context: AccountingContext,
  database: BankDatabase,
) {
  return {
    async getEvidence(input: Json): Promise<BankEvidenceResult> {
      const query = evidenceQuerySchema.safeParse(input);

      if (!query.success) {
        return NOT_FOUND;
      }

      const { legalEntityId, ...asked } = query.data;

      return await readBankEvidence(
        context,
        database,
        asked,
        legalEntityId ?? null,
        PAGE,
      );
    },

    async addAccount(
      input: Json,
    ): Promise<ChangeResult<BankAccountAdded, BankRefusal>> {
      const asked = commandOf(
        accountCommandSchema,
        namesOf(accountCommandSchema),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { data, error } = await database.rpc("add_bank_account", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_label: asked.command.label,
        p_last4: asked.command.last4,
        p_currency: asked.command.currency,
        p_command_id: asked.command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, bankRefusedRow, bankAccountAddedRow);
    },

    async withdrawStatement(
      input: Json,
    ): Promise<ChangeResult<BankStatementWithdrawn, BankRefusal>> {
      const asked = commandOf(
        statementWithdrawalSchema,
        namesOf(statementWithdrawalSchema),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { data, error } = await database.rpc("withdraw_bank_statement", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_statement_id: asked.command.statementId,
        p_reason: asked.command.reason,
        p_command_id: asked.command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, bankRefusedRow, bankStatementWithdrawnRow);
    },

    async confirmEvidence(
      input: Json,
    ): Promise<ChangeResult<BankEvidenceChanged, BankRefusal>> {
      const asked = commandOf(
        confirmationSchema,
        namesOf(confirmationSchema),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { data, error } = await database.rpc("confirm_bank_evidence", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_bank_account_id: asked.command.bankAccountId,
        p_bank_date: asked.command.bankDate,
        p_direction: asked.command.direction,
        p_amount_minor: asked.command.amountMinor,
        p_explanation: asked.command.explanation,
        p_replaces_observation_id: asked.command.replacesObservationId,
        p_command_id: asked.command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, bankRefusedRow, bankEvidenceChangedRow);
    },

    async withdrawEvidence(
      input: Json,
    ): Promise<ChangeResult<BankEvidenceChanged, BankRefusal>> {
      const asked = commandOf(
        evidenceWithdrawalSchema,
        namesOf(evidenceWithdrawalSchema),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { data, error } = await database.rpc("withdraw_bank_evidence", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_observation_id: asked.command.observationId,
        p_reason: asked.command.reason,
        p_command_id: asked.command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, bankRefusedRow, bankEvidenceChangedRow);
    },
  };
}
