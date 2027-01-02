import { z } from "zod";

import {
  entryPostedRow,
  entryPreviewRow,
  entryRefusedRow,
} from "./entries-rows";
import {
  askedTransferSchema,
  transferArgument,
  fundLoansSchema,
  openingLoanSchema,
  loanRecordedSchema,
} from "./fund-transfers-answer";
import {
  NOT_FOUND,
  scopeSchema,
  changeOf,
  commandOf,
  failureOf,
  readOf,
} from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { EntryPosted, EntryPreview, EntryRefusal } from "./entries-answer";
import type { AccountingContext } from "./service";
import type { ChangeResult, FoundResult } from "./service-answers";

const pairColumns = { lender_id: z.guid(), borrower_id: z.guid() };

const loansRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.guid(),
    opening_entry_id: z.guid().nullable(),
    loans: z.array(
      z.object({
        ...pairColumns,
        loan_id: z.guid(),
        lender: z.string(),
        borrower: z.string(),
        due_on: z.iso.date().nullable(),
        late: z.boolean(),
        lent: z.number(),
        paid: z.number(),
        open: z.number(),
        entry_ids: z.array(z.guid()),
        from_opening: z.boolean(),
      }),
    ),
    unpaired: z.array(
      z.object({
        fund_id: z.guid(),
        name: z.string(),
        side: z.string(),
        amount: z.number(),
      }),
    ),
    suggestions: z.array(z.object({ ...pairColumns, amount: z.number() })),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    openingEntryId: row.opening_entry_id,
    loans: row.loans.map((l) => ({
      loanId: l.loan_id,
      lenderId: l.lender_id,
      borrowerId: l.borrower_id,
      lender: l.lender,
      borrower: l.borrower,
      dueOn: l.due_on,
      late: l.late,
      lentCents: l.lent,
      paidCents: l.paid,
      openCents: l.open,
      entryIds: l.entry_ids,
      fromOpening: l.from_opening,
    })),
    unpaired: row.unpaired.map((u) => ({
      fundId: u.fund_id,
      name: u.name,
      side: u.side,
      amountCents: u.amount,
    })),
    suggestions: row.suggestions.map((s) => ({
      lenderId: s.lender_id,
      borrowerId: s.borrower_id,
      amountCents: s.amount,
    })),
  }))
  .pipe(fundLoansSchema);

const matchingLimit = z.object({
  outcome: z.literal("refused"),
  reason: z.literal("loan_opening_short"),
  amount: z.number().int().nonnegative(),
});

const recordedRow = z
  .object({ outcome: z.string(), loan_id: z.guid() })
  .transform((row) => ({ outcome: row.outcome, loanId: row.loan_id }))
  .pipe(loanRecordedSchema);

const previewCommandSchema = z.object({ transfer: askedTransferSchema });

const transferCommandSchema = previewCommandSchema.extend({
  previewSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  commandId: z.guid(),
});

export type TransferPreviewResult =
  | FoundResult<EntryPreview>
  | { readonly outcome: "invalid" };

export function createFundTransfersService(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async getLoans(input: Json) {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      return readOf(
        await database.rpc("read_fund_loans", {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: scope.data.legalEntityId ?? null,
        }),
        loansRow,
      );
    },
    async recordOpeningLoan(input: Json) {
      const asked = commandOf(
        openingLoanSchema,
        Object.keys(openingLoanSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("record_opening_fund_loan", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_opening_entry_id: command.openingEntryId,
        p_lender_id: command.lenderId,
        p_borrower_id: command.borrowerId,
        p_amount: command.amountCents,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      if (error) {
        return failureOf(error);
      }

      const limit = matchingLimit.safeParse(data);

      return limit.success
        ? { outcome: "limited" as const, amountCents: limit.data.amount }
        : changeOf(data, entryRefusedRow, recordedRow);
    },
    async previewTransfer(input: Json): Promise<TransferPreviewResult> {
      const asked = commandOf(
        previewCommandSchema,
        Object.keys(previewCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      return readOf(
        await database.rpc("preview_fund_transfer", {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: asked.entity,
          p_transfer: transferArgument(asked.command.transfer),
        }),
        entryPreviewRow,
      );
    },

    async postTransfer(
      input: Json,
    ): Promise<ChangeResult<EntryPosted, EntryRefusal>> {
      const asked = commandOf(
        transferCommandSchema,
        Object.keys(transferCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("post_fund_transfer", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_transfer: transferArgument(command.transfer),
        p_preview_sha256: command.previewSha256,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, entryRefusedRow, entryPostedRow);
    },
  };
}
