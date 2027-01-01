import { z } from "zod";

import { provesRollback } from "../../shared/command-outcome";
import { missingRow } from "../support-assignment-rows";
import {
  BUSINESS_PURPOSE_LIMIT,
  DECISION_NOTE_LIMIT,
  MERCHANT_LIMIT,
  currencyCode,
} from "./claim-answer";
import {
  expenseCardPaymentRow,
  expenseClaimSaveRow,
  expenseDecisionRow,
  ownExpensesRow,
  submittedExpensesRow,
} from "./claim-rows";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { OwnExpenses, SubmittedExpensesAnswer } from "./claim-answer";

export type NotFound = { readonly outcome: "not_permitted_or_not_found" };

export type Unavailable = {
  readonly outcome: "unavailable";
  readonly cause: unknown;
};

export type OwnExpensesResult =
  | { readonly outcome: "offered" }
  | { readonly outcome: "found"; readonly answer: OwnExpenses }
  | NotFound
  | Unavailable;

export type SubmittedExpensesResult =
  | { readonly outcome: "found"; readonly answer: SubmittedExpensesAnswer }
  | NotFound
  | Unavailable;

export type NotWritten =
  | { readonly outcome: "invalid" }
  | Unavailable
  | { readonly outcome: "unconfirmed"; readonly cause: unknown };

export type ExpenseClaimResult =
  | Readonly<z.infer<typeof expenseClaimSaveRow>>
  | NotWritten;

export type ExpenseDecisionResult =
  | Readonly<z.infer<typeof expenseDecisionRow>>
  | NotWritten;

export const NOT_FOUND: NotFound = { outcome: "not_permitted_or_not_found" };

const pageSchema = z.strictObject({ before: z.guid().optional() });

export const recordSchema = z.record(z.string(), z.unknown());

const identitySchema = z.guid();

export const text = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .regex(/^\P{Cc}+$/u);

const saveSchema = z.strictObject({
  expectedVersion: z.int().nonnegative(),
  incurredOn: z.iso.date(),
  merchant: text(MERCHANT_LIMIT),
  businessPurpose: text(BUSINESS_PURPOSE_LIMIT),
  currency: z.string().regex(/^[a-z]{3}$/u),
  amountMinor: z.int().positive(),
  paidByClaimant: z.literal(true),
  commandId: z.guid(),
});

const sentSchema = z.strictObject({
  expectedVersion: z.int().positive(),
  commandId: z.guid(),
});

const decisionSchema = z.discriminatedUnion("disposition", [
  z.strictObject({
    disposition: z.literal("approved"),
    commandId: z.guid(),
  }),
  z.strictObject({
    disposition: z.enum(["needs_information", "rejected"]),
    note: text(DECISION_NOTE_LIMIT),
    commandId: z.guid(),
  }),
]);

const cardPaymentSchema = z.strictObject({
  submissionId: z.guid(),
  claimId: z.guid(),
  version: z.int().positive(),
  paidBy: z.literal("organization_card"),
  status: z.literal("posted"),
  currency: currencyCode,
  amountMinor: z.int().positive(),
  commandId: z.guid(),
});

export const isRefused = (error: { code: string; hint: string }) =>
  error.code === "42501" && !error.hint;

type Answer = { data: unknown; error: { code: string; hint: string } | null };

export function writtenOf<Row>(
  { data, error }: Answer,
  rows: z.ZodType<Row>,
): Row | NotFound | NotWritten {
  if (error) {
    if (isRefused(error)) {
      return NOT_FOUND;
    }

    return {
      outcome: provesRollback(error.code) ? "unavailable" : "unconfirmed",
      cause: error,
    };
  }

  const row = rows.safeParse(data);

  return row.success ? row.data : { outcome: "unconfirmed", cause: row.error };
}

export function expenseClaimOperations(
  context: { readonly tenantId: string; readonly correlationId: string },
  database: Pick<RequestSessionClient, "rpc">,
) {
  async function onOwnClaim(
    name: "submit_expense_claim" | "close_expense_draft",
    input: Json,
  ): Promise<ExpenseClaimResult> {
    const body = recordSchema.safeParse(input);

    if (!body.success) {
      return { outcome: "invalid" };
    }

    const { claimId, ...rest } = body.data;
    const claim = identitySchema.safeParse(claimId);

    if (!claim.success) {
      return NOT_FOUND;
    }

    const command = sentSchema.safeParse(rest);

    if (!command.success) {
      return { outcome: "invalid" };
    }

    return writtenOf(
      await database.rpc(name, {
        p_tenant_id: context.tenantId,
        p_claim_id: claim.data,
        p_expected_version: command.data.expectedVersion,
        p_command_id: command.data.commandId,
        p_correlation_id: context.correlationId,
      }),
      expenseClaimSaveRow,
    );
  }

  return {
    async listOwnExpenses(
      input: Json,
      view: "entry" | "history-entry" | "legacy" | "history" = "history",
    ): Promise<OwnExpensesResult> {
      const page = pageSchema.safeParse(input);

      if (!page.success) {
        return NOT_FOUND;
      }

      const entryOnly = view === "entry" || view === "history-entry";

      const query = database.rpc("read_own_expenses", {
        p_tenant_id: context.tenantId,
        p_before: page.data.before ?? null,
        p_entry_only: view === "history" ? null : entryOnly,
      });

      const { data, error } = await (view === "history-entry"
        ? query.setHeader("x-asym-expense-list", "history")
        : query);

      if (error) {
        return isRefused(error)
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      if (missingRow.safeParse(data).success) {
        return NOT_FOUND;
      }

      if (entryOnly) {
        const offered = z
          .strictObject({ outcome: z.literal("offered") })
          .safeParse(data);

        return offered.success
          ? offered.data
          : { outcome: "unavailable", cause: offered.error };
      }

      const row = ownExpensesRow.safeParse(data);

      return row.success
        ? { outcome: "found", answer: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async saveOwnExpense(input: Json): Promise<ExpenseClaimResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const { claimId = null, supportAssignmentId, ...rest } = body.data;
      const claim = identitySchema.nullable().safeParse(claimId);
      const support = identitySchema.safeParse(supportAssignmentId);

      if (!claim.success || !support.success) {
        return NOT_FOUND;
      }

      const command = saveSchema.safeParse(rest);

      if (
        !command.success ||
        (command.data.expectedVersion === 0) !== (claim.data === null)
      ) {
        return { outcome: "invalid" };
      }

      return writtenOf(
        await database.rpc("save_expense_claim", {
          p_tenant_id: context.tenantId,
          p_claim_id: claim.data,
          p_expected_version: command.data.expectedVersion,
          p_support_id: support.data,
          p_incurred_on: command.data.incurredOn,
          p_merchant: command.data.merchant,
          p_business_purpose: command.data.businessPurpose,
          p_currency: command.data.currency,
          p_amount_minor: command.data.amountMinor,
          p_paid_by_claimant: command.data.paidByClaimant,
          p_command_id: command.data.commandId,
          p_correlation_id: context.correlationId,
        }),
        expenseClaimSaveRow,
      );
    },

    sendOwnExpense: (input: Json) => onOwnClaim("submit_expense_claim", input),

    putAwayOwnExpense: (input: Json) =>
      onOwnClaim("close_expense_draft", input),

    async listSubmittedExpenses(input: Json): Promise<SubmittedExpensesResult> {
      const page = pageSchema.safeParse(input);

      if (!page.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_submitted_expenses", {
        p_tenant_id: context.tenantId,
        p_before: page.data.before ?? null,
      });

      if (error) {
        return isRefused(error)
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      if (missingRow.safeParse(data).success) {
        return NOT_FOUND;
      }

      const row = submittedExpensesRow.safeParse(data);

      return row.success
        ? { outcome: "found", answer: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async decideExpense(input: Json): Promise<ExpenseDecisionResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const { submissionId, ...rest } = body.data;
      const submission = identitySchema.safeParse(submissionId);

      if (!submission.success) {
        return NOT_FOUND;
      }

      const command = decisionSchema.safeParse(rest);

      if (!command.success) {
        return { outcome: "invalid" };
      }

      return writtenOf(
        await database.rpc("decide_expense_claim", {
          p_tenant_id: context.tenantId,
          p_submission_id: submission.data,
          p_disposition: command.data.disposition,
          p_note: "note" in command.data ? command.data.note : null,
          p_command_id: command.data.commandId,
          p_correlation_id: context.correlationId,
        }),
        expenseDecisionRow,
      );
    },

    async disputeExpensePayer(input: Json): Promise<ExpenseDecisionResult> {
      const finding = cardPaymentSchema.safeParse(input);

      if (!finding.success) {
        return { outcome: "invalid" };
      }

      return writtenOf(
        await database.rpc("record_expense_card_payment", {
          p_tenant_id: context.tenantId,
          p_submission_id: finding.data.submissionId,
          p_claim_id: finding.data.claimId,
          p_version: finding.data.version,
          p_currency: finding.data.currency,
          p_amount_minor: finding.data.amountMinor,
          p_command_id: finding.data.commandId,
          p_correlation_id: context.correlationId,
        }),
        expenseCardPaymentRow,
      );
    },
  };
}
