import { z } from "zod";

import { ENTRY_CENTS_LIMIT } from "./entries-answer";
import { setupNotStartedRow } from "./policy-rows";
import {
  LISTS,
  MATCHES_LIMIT,
  OPENING_ITEMS_LIMIT,
  RECONCILIATION_CENTS_LIMIT,
  RECONCILIATION_PAGE,
  matchInputSchema,
  openingItemInputSchema,
} from "./reconciliation-answer";
import {
  bankEvidenceRow,
  bankLedgerLinkedRow,
  booksNotStartedRow,
  finishedReconciliationRow,
  reconciliationChangedRow,
  reconciliationListRows,
  reconciliationRefusedRow,
  reconciliationRow,
  reconciliationsRow,
} from "./reconciliation-rows";
import {
  NOT_FOUND,
  changeOf,
  commandOf,
  failureOf,
  readFailureOf,
  refusalOf,
} from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type {
  BankEvidence,
  BankLedgerLinked,
  FinishedReconciliation,
  Reconciliation,
  ReconciliationBlock,
  ReconciliationChanged,
  ReconciliationList,
  ReconciliationRefusal,
  Reconciliations,
} from "./reconciliation-answer";
import type { AccountingContext } from "./service";
import type { ChangeResult, NotFound, Unavailable } from "./service-answers";

export type ReconciliationDatabase = Pick<RequestSessionClient, "rpc">;

export type ReadResult<Found> =
  | { readonly outcome: "found"; readonly found: Found }
  | { readonly outcome: "blocked"; readonly reason: ReconciliationBlock }
  | NotFound
  | Unavailable;

type Change<Changed> = Promise<ChangeResult<Changed, ReconciliationRefusal>>;

const revision = z.number().int().nonnegative();

const wholeNumber = z
  .string()
  .regex(/^\d{1,9}$/u)
  .transform(Number);

const centsText = z
  .string()
  .regex(/^\d{1,14}$/u)
  .transform(Number)
  .refine((cents) => cents <= ENTRY_CENTS_LIMIT * 10);

const overviewQuery = z.strictObject({ legalEntityId: z.guid().optional() });

const oneQuery = overviewQuery.extend({ reconciliationId: z.guid() });

const listQuery = oneQuery.extend({
  list: z.enum(LISTS),
  open: z.literal("only").optional(),
  amountCents: centsText.optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  offset: wholeNumber.optional(),
});

const finishedQuery = oneQuery.extend({
  sequence: wholeNumber.refine((sequence) => sequence >= 1),
  offset: wholeNumber.optional(),
});

const linkCommand = z.strictObject({
  bankAccountId: z.guid(),
  accountId: z.guid().nullable(),
  reason: z.string().max(5000).nullable(),
  expectedRevision: revision,
  commandId: z.guid(),
});

const balance = z
  .number()
  .int()
  .min(-RECONCILIATION_CENTS_LIMIT)
  .max(RECONCILIATION_CENTS_LIMIT);

const statementFields = z.strictObject({
  bankAccountId: z.guid(),
  reconciliationId: z.guid().nullable(),
  endDate: z.iso.date(),
  closingCents: balance,
  openingCents: balance.nullable(),
  openingList: z.array(openingItemInputSchema).max(OPENING_ITEMS_LIMIT),
  expectedRevision: revision,
  commandId: z.guid(),
});

const statementCommand = statementFields.refine(
  ({ reconciliationId, expectedRevision }) =>
    (reconciliationId === null) === (expectedRevision === 0),
);

const matchesCommand = z.strictObject({
  reconciliationId: z.guid(),
  matches: z.array(matchInputSchema).max(MATCHES_LIMIT),
  undo: z.array(z.guid()).max(MATCHES_LIMIT),
  expectedRevision: revision,
  commandId: z.guid(),
});

const settlementCommand = z.strictObject({
  reconciliationId: z.guid(),
  action: z.enum(["finish", "reopen"]),
  reason: z.string().max(5000).nullable(),
  expectedRevision: revision,
  commandId: z.guid(),
});

const acceptanceCommand = z.strictObject({
  reconciliationId: z.guid(),
  changesSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  reason: z.string().max(5000),
  expectedRevision: revision,
  commandId: z.guid(),
});

const namesOf = (schema: z.ZodObject) => Object.keys(schema.shape);

export function foundIn<Found>(
  data: Json,
  row: z.ZodType<Found>,
): ReadResult<Found> {
  const refusal = refusalOf(data);

  if (refusal) {
    return refusal;
  }

  if (setupNotStartedRow.safeParse(data).success) {
    return { outcome: "blocked", reason: "setup_not_started" };
  }

  if (booksNotStartedRow.safeParse(data).success) {
    return { outcome: "blocked", reason: "books_not_started" };
  }

  const found = row.safeParse(data);

  return found.success
    ? { outcome: "found", found: found.data }
    : { outcome: "unavailable", cause: found.error };
}

export function createReconciliationService(
  context: AccountingContext,
  database: ReconciliationDatabase,
) {
  const scope = (entity: string | null | undefined) => ({
    p_tenant_id: context.tenantId,
    p_legal_entity_id: entity ?? null,
  });

  return {
    async getReconciliations(
      input: Json,
    ): Promise<ReadResult<Reconciliations>> {
      const query = overviewQuery.safeParse(input);

      if (!query.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc(
        "read_bank_reconciliations",
        scope(query.data.legalEntityId),
      );

      return error ? readFailureOf(error) : foundIn(data, reconciliationsRow);
    },

    async getReconciliation(input: Json): Promise<ReadResult<Reconciliation>> {
      const query = oneQuery.safeParse(input);

      if (!query.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_bank_reconciliation", {
        ...scope(query.data.legalEntityId),
        p_reconciliation_id: query.data.reconciliationId,
      });

      return error ? readFailureOf(error) : foundIn(data, reconciliationRow);
    },

    async getList(input: Json): Promise<ReadResult<ReconciliationList>> {
      const query = listQuery.safeParse(input);

      if (!query.success) {
        return NOT_FOUND;
      }

      const asked = query.data;

      const { data, error } = await database.rpc(
        "read_bank_reconciliation_list",
        {
          ...scope(asked.legalEntityId),
          p_reconciliation_id: asked.reconciliationId,
          p_list: asked.list,
          p_only_open: asked.open === "only",
          p_amount: asked.amountCents ?? null,
          p_from: asked.from ?? null,
          p_to: asked.to ?? null,
          p_offset: asked.offset ?? 0,
          p_limit: RECONCILIATION_PAGE,
        },
      );

      return error
        ? readFailureOf(error)
        : foundIn(data, reconciliationListRows[asked.list]);
    },

    async getFinished(
      input: Json,
    ): Promise<ReadResult<FinishedReconciliation>> {
      const query = finishedQuery.safeParse(input);

      if (!query.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc(
        "read_finished_bank_reconciliation",
        {
          ...scope(query.data.legalEntityId),
          p_reconciliation_id: query.data.reconciliationId,
          p_sequence: query.data.sequence,
          p_offset: query.data.offset ?? 0,
          p_limit: RECONCILIATION_PAGE,
        },
      );

      return error
        ? readFailureOf(error)
        : foundIn(data, finishedReconciliationRow);
    },

    async getEvidence(input: Json): Promise<ReadResult<BankEvidence>> {
      const query = oneQuery.safeParse(input);

      if (!query.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_bank_evidence_changes", {
        ...scope(query.data.legalEntityId),
        p_reconciliation_id: query.data.reconciliationId,
      });

      return error ? readFailureOf(error) : foundIn(data, bankEvidenceRow);
    },

    async acceptEvidence(input: Json): Change<ReconciliationChanged> {
      const asked = commandOf(
        acceptanceCommand,
        namesOf(acceptanceCommand),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc(
        "accept_bank_evidence_change",
        {
          ...scope(asked.entity),
          p_reconciliation_id: command.reconciliationId,
          p_expected_revision: command.expectedRevision,
          p_changes_sha256: command.changesSha256,
          p_reason: command.reason,
          p_command_id: command.commandId,
          p_correlation_id: context.correlationId,
        },
      );

      return error
        ? failureOf(error)
        : changeOf(data, reconciliationRefusedRow, reconciliationChangedRow);
    },

    async linkAccount(input: Json): Change<BankLedgerLinked> {
      const asked = commandOf(linkCommand, namesOf(linkCommand), input);

      if (asked.outcome !== "read") {
        return asked;
      }

      const { data, error } = await database.rpc("link_bank_ledger", {
        ...scope(asked.entity),
        p_bank_account_id: asked.command.bankAccountId,
        p_chart_entry_id: asked.command.accountId,
        p_reason: asked.command.reason,
        p_expected_revision: asked.command.expectedRevision,
        p_command_id: asked.command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, reconciliationRefusedRow, bankLedgerLinkedRow);
    },

    async saveStatement(input: Json): Change<ReconciliationChanged> {
      const asked = commandOf(
        statementCommand,
        namesOf(statementFields),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("save_bank_reconciliation", {
        ...scope(asked.entity),
        p_bank_account_id: command.bankAccountId,
        p_reconciliation_id: command.reconciliationId,
        p_statement: {
          end_date: command.endDate,
          closing_balance: command.closingCents,
          opening_balance: command.openingCents,
          opening_list: command.openingList.map((item) => ({
            open_item_id: item.openItemId,
            date: item.date,
            reference: item.reference.trim(),
            amount: item.amountCents,
            ...(item.missingFrom !== undefined && {
              missing_from: item.missingFrom,
            }),
          })),
        },
        p_expected_revision: command.expectedRevision,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, reconciliationRefusedRow, reconciliationChangedRow);
    },

    async changeMatches(input: Json): Change<ReconciliationChanged> {
      const asked = commandOf(matchesCommand, namesOf(matchesCommand), input);

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("change_bank_matches", {
        ...scope(asked.entity),
        p_reconciliation_id: command.reconciliationId,
        p_matches: command.matches.map(({ bank, books }) => ({
          bank,
          books: books.map((one) =>
            "openItemId" in one
              ? { open_item_id: one.openItemId }
              : { entry_id: one.entryId, ordinal: one.ordinal },
          ),
        })),
        p_undo: command.undo,
        p_expected_revision: command.expectedRevision,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, reconciliationRefusedRow, reconciliationChangedRow);
    },

    async settle(input: Json): Change<ReconciliationChanged> {
      const asked = commandOf(
        settlementCommand,
        namesOf(settlementCommand),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("settle_bank_reconciliation", {
        ...scope(asked.entity),
        p_reconciliation_id: command.reconciliationId,
        p_action: command.action,
        p_reason: command.reason,
        p_expected_revision: command.expectedRevision,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, reconciliationRefusedRow, reconciliationChangedRow);
    },
  };
}
