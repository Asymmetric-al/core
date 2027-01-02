import { z } from "zod";

import {
  openingFileKeptSchema,
  openingFileRefusalSchema,
  openingReviewSchema,
} from "./opening-answer";

import type { OpeningPackage } from "./opening-package";

const lineRow = z
  .object({
    line: z.number(),
    account: z.string().nullable(),
    account_role: z.string().nullable(),
    account_name: z.string().nullable(),
    fund_id: z.string().nullable(),
    balance: z.number().nullable(),
    closing_balance: z.number().nullable(),
    source: z.string().nullable(),
    reason: z.string().nullable(),
    purpose: z.string().nullable(),
    ends_on: z.string().nullable(),
    date_alone: z.boolean().nullish(),
    perpetual: z.boolean().nullable(),
    gift_id: z.string().nullable(),
    gift_reference: z.string().nullable(),
    file_id: z.string().nullable(),
  })
  .transform((row) => ({
    line: row.line,
    account: row.account,
    accountRole: row.account_role,
    accountName: row.account_name,
    fundId: row.fund_id,
    balance: row.balance,
    closingBalance: row.closing_balance,
    source: row.source,
    reason: row.reason,
    purpose: row.purpose,
    endsOn: row.ends_on,
    ...(row.date_alone !== undefined && { dateAlone: row.date_alone }),
    perpetual: row.perpetual,
    giftId: row.gift_id,
    giftReference: row.gift_reference,
    fileId: row.file_id,
  }));

const versionRow = z
  .object({
    preparation: z.number(),
    version: z.number(),
    saved_at: z.string(),
    saved_by_name: z.string().nullable(),
  })
  .transform((row) => ({
    preparation: row.preparation,
    version: row.version,
    savedAt: row.saved_at,
    savedByName: row.saved_by_name,
  }));

const disputePart = z.object({
  fund_id: z.string().nullable(),
  fund_name: z.string().nullable(),
  amount: z.number(),
  carried: z.number(),
});

const disputePartRow = z
  .union([
    disputePart.extend({
      without_program_fund: z.boolean(),
      of_one_worker: z.never().optional(),
    }),
    disputePart.extend({
      of_one_worker: z.boolean(),
      without_program_fund: z.never().optional(),
    }),
  ])
  .transform((part) => ({
    fundId: part.fund_id,
    fundName: part.fund_name,
    amount: part.amount,
    carried: part.carried,
    ...(part.without_program_fund === undefined
      ? { ofOneWorker: part.of_one_worker }
      : { withoutProgramFund: part.without_program_fund }),
  }));

const notReadRow = z
  .object({ read: z.literal(false), unclear_payouts: z.never().optional() })
  .transform(() => ({ state: "not_read" }));

const unclearRow = z
  .object({
    read: z.literal(false),
    unclear_payouts: z.number().int().positive(),
    amount: z.number(),
    undecided: z.number(),
  })
  .transform((row) => ({
    state: "payout_arrival_unclear",
    amount: row.amount,
    undecided: row.undecided,
    unclearPayouts: row.unclear_payouts,
  }));

const heldRow = z
  .object({
    read: z.literal(true),
    amount: z.number(),
    undecided: z.number(),
    on_its_way: z.number(),
    payouts: z.number(),
  })
  .transform((row) => ({
    state: "read",
    amount: row.amount,
    undecided: row.undecided,
    onItsWay: row.on_its_way,
    payouts: row.payouts,
  }));

export const openingReviewRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    preparation: z.number(),
    content_sha256: z.string(),
    state: z.string(),
    attested: z.boolean(),
    saved_at: z.string(),
    saved_by_name: z.string().nullable(),
    outside_books: z.string(),
    old_books_after_opening: z.string().nullable(),
    entry_id: z.string().nullable(),
    findings: z.array(
      z
        .object({
          reason: z.string(),
          line: z.number().default(0),
          fund_id: z.string().nullable().default(null),
          amount: z.number().nullable().default(null),
          reference: z.string().nullable().default(null),
        })
        .transform((row) => ({
          reason: row.reason,
          line: row.line || null,
          fundId: row.fund_id,
          amount: row.amount,
          reference: row.reference,
        })),
    ),
    lines: z.array(lineRow),
    funds: z.array(
      z
        .object({
          fund_id: z.string(),
          fund_name: z.string().nullable(),
          debit_amount: z.number(),
          credit_amount: z.number(),
          closing_balance: z.number().nullable(),
        })
        .transform((row) => ({
          fundId: row.fund_id,
          fundName: row.fund_name,
          debitAmount: row.debit_amount,
          creditAmount: row.credit_amount,
          closingBalance: row.closing_balance,
        })),
    ),
    fund_choices: z.array(
      z
        .object({ fund_id: z.string(), fund_name: z.string() })
        .transform((row) => ({
          fundId: row.fund_id,
          fundName: row.fund_name,
        })),
    ),
    files: z.array(
      z
        .object({
          file_id: z.string(),
          shows: z.string(),
          label: z.string(),
          kept_at: z.string(),
          kept_by_name: z.string().nullable(),
        })
        .transform((row) => ({
          fileId: row.file_id,
          shows: row.shows,
          label: row.label,
          keptAt: row.kept_at,
          keptByName: row.kept_by_name,
        })),
    ),
    gifts_before: z.array(
      z
        .object({
          fund_id: z.string().nullable(),
          fund_name: z.string().nullable(),
          gifts: z.number(),
          amount: z.number(),
        })
        .transform((row) => ({
          fundId: row.fund_id,
          fundName: row.fund_name,
          gifts: row.gifts,
          amount: row.amount,
        })),
    ),
    open_disputes: z.array(
      z
        .object({
          gift_id: z.string().nullable(),
          reference: z.string().nullable(),
          gift_date: z.string().nullable(),
          amount: z.number().nullable(),
          beyond: z.number(),
          unrecorded: z.boolean(),
          parts: z.array(disputePartRow),
        })
        .transform((row) => ({
          giftId: row.gift_id,
          reference: row.reference,
          giftDate: row.gift_date,
          amount: row.amount,
          beyond: row.beyond,
          unrecorded: row.unrecorded,
          parts: row.parts,
        })),
    ),
    at_the_processor: z.union([notReadRow, unclearRow, heldRow]).nullish(),
    version: z.number(),
    versions: z.array(versionRow),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    preparation: row.preparation,
    contentSha256: row.content_sha256,
    state: row.state,
    attested: row.attested,
    savedAt: row.saved_at,
    savedByName: row.saved_by_name,
    outsideBooks: row.outside_books,
    oldBooksAfterOpening: row.old_books_after_opening,
    entryId: row.entry_id,
    findings: row.findings,
    lines: row.lines,
    funds: row.funds,
    fundChoices: row.fund_choices,
    files: row.files,
    giftsBefore: row.gifts_before,
    openDisputes: row.open_disputes,
    ...(row.at_the_processor !== undefined && {
      atTheProcessor: row.at_the_processor,
    }),
    version: row.version,
    versions: row.versions,
  }))
  .pipe(openingReviewSchema.omit({ filesCanBeAdded: true }));

export const openingUnknownRow = z.object({
  outcome: z.literal("refused"),
  reason: z.literal("package_unknown"),
});

export const openingFileKeptRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    file_id: z.string(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    fileId: row.file_id,
  }))
  .pipe(openingFileKeptSchema);

export const openingFileRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: openingFileRefusalSchema,
});

export const openingPackageArgument = ({
  oldBooksAfterOpening,
  lines,
}: OpeningPackage) => ({
  old_books_after_opening: oldBooksAfterOpening,
  lines: lines.map((line) => ({
    account: line.account,
    fund_id: line.fundId,
    balance: line.balance,
    closing_balance: line.closingBalance,
    source: line.source,
    reason: line.reason,
    purpose: line.purpose,
    ends_on: line.endsOn,
    ...(line.dateAlone !== undefined && { date_alone: line.dateAlone }),
    perpetual: line.perpetual,
    gift_id: line.giftId,
    gift_reference: line.giftReference,
    file_id: line.fileId,
  })),
});
