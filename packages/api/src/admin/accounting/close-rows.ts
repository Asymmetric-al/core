import { z } from "zod";

import { accountingCloseSchema, closeRefusalSchema } from "./close-answer";
import { evidenceChangeRow } from "./reconciliation-rows";

const CARD_ROLES = new Set(["other_liability", "accrued_expense"]);

const itemRow = z
  .object({
    kind: z.string(),
    unclear_payouts: z.number().int().positive().optional(),
    id: z.string(),
    ordinal: z.number().nullish(),
    date: z.string().nullish(),
    amount: z.number().nullish(),
    currency: z.string().nullish(),
    state: z.string().nullish(),
    what: z.string().nullish(),
    why: z.string().nullish(),
    waits_for: z.string().nullish(),
    short: z.number().nullish(),
    difference: z.number().nullish(),
  })
  .transform((row) => ({
    kind: row.kind,
    ...(row.unclear_payouts !== undefined && {
      unclearPayouts: row.unclear_payouts,
    }),
    id: row.id,
    ordinal: row.ordinal ?? null,
    date: row.date ?? null,
    amountCents: row.amount ?? null,
    currency: row.currency ?? null,
    state: row.state ?? null,
    what: row.what ?? null,
    why: row.why ?? null,
    waitsFor: row.waits_for ?? null,
    shortCents: row.short ?? null,
    differenceCents: row.difference ?? null,
  }));

const unexplainedRow = z.object({
  why: z.string(),
  bank_account_id: z.string().nullable(),
  bank_account: z.string().nullable(),
  month: z.string().nullable(),
  amount: z.number().nullable(),
});

function linkOf(bankAccountId: string | null, linkedId: string | null) {
  if (linkedId === null) {
    return "unlinked";
  }

  return bankAccountId === linkedId ? "linked" : "replaced";
}

const viewRow = z.object({
  month: z.string(),
  closes_year: z.boolean(),
  revision: z.number(),
  findings: z.array(
    z
      .object({
        code: z.string(),
        state: z.string(),
        found: z.number(),
        amount: z.number().nullable(),
        items: z.array(itemRow),
      })
      .transform((row) => ({
        code: row.code,
        state: row.state,
        found: row.found,
        amountCents: row.amount,
        items: row.items,
      })),
  ),
  statements: z.array(z.object({ code: z.string(), text: z.string() })),
  accounts: z.array(
    z.object({
      account_id: z.string(),
      number: z.string(),
      name: z.string(),
      role: z.string(),
      balance: z.number(),
    }),
  ),
  bank_accounts: z.array(
    z.object({
      account_id: z.string(),
      bank_account_id: z.string().nullable(),
      status: z.string(),
      reconciled_through: z.string().nullable(),
      difference: z.number().nullable(),
      changes: z.array(evidenceChangeRow),
      open_items: z.number(),
      taken_back: z.number(),
      unexplained: z.array(unexplainedRow),
      may_accept: z.boolean(),
    }),
  ),
  year_end_exception: z.object({ amount: z.number().nullable() }).nullable(),
});

export const accountingCloseRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    view: viewRow,
    view_sha256: z.string(),
    gifts_in_intake: z.number(),
    second_person_asked: z.boolean(),
    prepared_by_you: z.boolean(),
    may_accept_exceptions: z.boolean(),
    cards_last_month: z.array(z.string()).nullable(),
  })
  .transform(({ view, ...row }) => ({
    legalEntityId: row.legal_entity_id,
    periodStart: view.month,
    closesYear: view.closes_year,
    revision: view.revision,
    viewSha256: row.view_sha256,
    findings: view.findings,
    statements: view.statements,
    liabilities: view.accounts
      .filter(({ role }) => CARD_ROLES.has(role))
      .map((account) => ({
        accountId: account.account_id,
        number: account.number,
        name: account.name,
        owedCents: 0 - account.balance,
      })),
    bankAccounts: view.bank_accounts.map((bank) => {
      const account = view.accounts.find(
        ({ account_id: id }) => id === bank.account_id,
      );

      return {
        accountId: bank.account_id,
        number: account?.number,
        name: account?.name,
        status: bank.status,
        reconciledThrough: bank.reconciled_through,
        differenceCents: bank.difference,
        changes: bank.changes,
        openItemsCents: bank.open_items,
        takenBackCents: bank.taken_back,
        unexplained: bank.unexplained.map((one) => ({
          why: one.why,
          bankAccount: one.bank_account,
          link: linkOf(one.bank_account_id, bank.bank_account_id),
          month: one.month,
          amountCents: one.amount,
        })),
        mayAccept: bank.may_accept,
      };
    }),
    yearEndExceptionCents: view.year_end_exception?.amount ?? null,
    mayAcceptExceptions: row.may_accept_exceptions,
    cardsLastMonth: row.cards_last_month ?? [],
    giftsInIntake: row.gifts_in_intake,
    needsSomeoneElse: row.second_person_asked && row.prepared_by_you,
  }))
  .pipe(accountingCloseSchema);

export const closeRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: closeRefusalSchema,
});
