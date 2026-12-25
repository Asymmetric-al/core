import { z } from "zod";

import {
  accountingBooksSchema,
  booksChangedSchema,
  booksRefusalSchema,
} from "./answer";
import { openingPackageArgument } from "./opening-rows";

import type { BooksAnswers } from "./answer";

const decisionRow = z
  .object({
    outcome: z.string(),
    reason: z.string(),
    decided_at: z.string(),
    decided_by_name: z.string().nullable(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    reason: row.reason,
    decidedAt: row.decided_at,
    decidedByName: row.decided_by_name,
  }));

const preparationRow = z
  .object({
    preparation: z.number(),
    content: z.object({
      rules_version: z.literal(1),
      path: z.string(),
      answers: z.strictObject({
        outside_books: z.string(),
        basis: z.string(),
        currency: z.string(),
        foreign_items: z.string(),
        field_offices: z.string(),
        fiscal_year_first_month: z.number(),
        opening_date: z.string(),
        chart: z
          .array(
            z
              .strictObject({
                account_role: z.string(),
                number: z.string(),
                name: z.string(),
              })
              .transform((row) => ({
                accountRole: row.account_role,
                number: row.number,
                name: row.name,
              })),
          )
          .default([]),
      }),
      attestation: z.string(),
      acceptance: z.string(),
      limits: z.tuple([
        z.literal("no_move_from_native_books_yet"),
        z.literal("no_year_close_with_offline_gifts_yet"),
      ]),
    }),
    attested: z.boolean(),
    content_sha256: z.string(),
    attested_at: z.string(),
    attested_by_name: z.string().nullable(),
    waiting_for: z.array(z.string()),
    decision: decisionRow.nullable(),
  })
  .transform(({ content, ...row }) => ({
    preparation: row.preparation,
    path: content.path,
    attested: row.attested,
    answers: {
      outsideBooks: content.answers.outside_books,
      basis: content.answers.basis,
      currency: content.answers.currency,
      foreignItems: content.answers.foreign_items,
      fieldOffices: content.answers.field_offices,
      fiscalYearFirstMonth: content.answers.fiscal_year_first_month,
      openingDate: content.answers.opening_date,
      chart: content.answers.chart,
    },
    attestation: content.attestation,
    acceptance: content.acceptance,
    contentSha256: row.content_sha256,
    attestedAt: row.attested_at,
    attestedByName: row.attested_by_name,
    waitingFor: row.waiting_for,
    decision: row.decision,
  }));

const attestationRow = z.object({ text: z.string(), sha256: z.string() });

export const accountingBooksRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    state: z.string(),
    kind: z.string().nullable(),
    effective_from: z.string().nullable(),
    today: z.string(),
    earlier_activity: z.array(z.string()),
    refusal: z.string().nullable(),
    can_start: z.boolean(),
    attestation: attestationRow,
    package_attestations: z.object({
      none: attestationRow,
      exist: attestationRow,
    }),
    preparations: z.array(preparationRow),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    state: row.state,
    kind: row.kind,
    effectiveFrom: row.effective_from,
    today: row.today,
    earlierActivity: row.earlier_activity,
    refusal: row.refusal,
    canStart: row.can_start,
    attestation: row.attestation,
    packageAttestations: row.package_attestations,
    preparations: row.preparations,
  }))
  .pipe(accountingBooksSchema);

export const booksChangedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    preparation: z.number(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    preparation: row.preparation,
  }))
  .pipe(booksChangedSchema);

export const booksStaleRow = z.object({ outcome: z.literal("stale") });

export const booksRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: booksRefusalSchema,
});

export function booksAnswersArgument(answers: BooksAnswers) {
  const asked = {
    outside_books: answers.outsideBooks,
    basis: answers.basis,
    currency: answers.currency,
    foreign_items: answers.foreignItems,
    field_offices: answers.fieldOffices,
    fiscal_year_first_month: answers.fiscalYearFirstMonth,
    opening_date: answers.openingDate,
    chart: answers.chart.map(({ accountRole, number, name }) => ({
      account_role: accountRole,
      number,
      name,
    })),
  };

  return answers.openingPackage
    ? { ...asked, package: openingPackageArgument(answers.openingPackage) }
    : asked;
}
