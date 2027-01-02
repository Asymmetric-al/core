import { z } from "zod";

import {
  accountingEntriesSchema,
  entryDetailSchema,
  entryPostedSchema,
  entryPreviewSchema,
  entryRefusalSchema,
} from "./entries-answer";
import { namedPreviewSchema } from "./named-entries-answer";
import { namedFactSchema } from "./named-facts";
import { refundDatesRow } from "./releases-rows";

import type { JsonObject } from "@asym/database/types";
import type { AskedEntry, AskedLine } from "./entries-answer";

function lineArgument(line: AskedLine): JsonObject {
  const asked = {
    account_id: line.accountId,
    fund_id: line.fundId,
    debit_amount: line.debitCents,
    credit_amount: line.creditCents,
    donor_restriction: line.donorRestriction,
    expense_function: line.expenseFunction,
    activity_region: line.activityRegion,
  };

  return line.restrictionKey === null
    ? asked
    : { ...asked, restriction_key: line.restrictionKey };
}

export const entryArgument = (entry: AskedEntry): JsonObject => ({
  entry_date: entry.entryDate,
  entry_kind: entry.entryKind,
  reason: entry.reason,
  reference: entry.reference,
  correction: entry.correction,
  ...(entry.correction === null &&
    entry.separate && { separate: entry.separate }),
  corrects_entry_id: entry.correction === null ? null : entry.correctsEntryId,
  lines: entry.correction === "reversal" ? null : entry.lines.map(lineArgument),
});

const expenseRow = z
  .object({ expense_function: z.string(), activity_region: z.string() })
  .transform((row) => ({
    expenseFunction: row.expense_function,
    activityRegion: row.activity_region,
  }));

const costOfEntryRow = z
  .object({
    component_id: z.string(),
    class: z.string().nullable(),
    booked_before: z.number(),
    whole: z.number(),
  })
  .transform((row) => ({
    componentId: row.component_id,
    class: row.class,
    bookedBefore: row.booked_before,
    whole: row.whole,
  }));

const payoutOfEntryRow = z
  .object({
    payout_id: z.string(),
    amount: z.number(),
    left_entry_id: z.string().nullable(),
    by_hand: z.boolean(),
    because: z.string().nullable(),
    undoes_entry_id: z.string().nullable(),
    taken_back_entry_id: z.string().nullable(),
    take_back: z.string().nullable(),
    take_back_problem: z.string().nullable(),
  })
  .transform((row) => ({
    payoutId: row.payout_id,
    amount: row.amount,
    leftEntryId: row.left_entry_id,
    byHand: row.by_hand,
    because: row.because,
    undoesEntryId: row.undoes_entry_id,
    takenBackEntryId: row.taken_back_entry_id,
    takeBack: row.take_back,
    takeBackProblem: row.take_back_problem,
  }));

const namedFactRow = z
  .object({
    act: z.string(),
    given: z.string().nullable(),
    valued: z.string().nullable(),
    file: z
      .object({ file_id: z.string(), content_type: z.string() })
      .transform((row) => ({
        fileId: row.file_id,
        contentType: row.content_type,
      }))
      .nullable(),
    gifts: z.array(
      z
        .object({
          gift_id: z.string().nullable(),
          date: z.string().nullable(),
          amount: z.number(),
          opening_line: z.number().nullable(),
          reference: z.string().nullable(),
        })
        .transform((row) => ({
          giftId: row.gift_id,
          date: row.date,
          amountCents: row.amount,
          openingLine: row.opening_line,
          reference: row.reference,
        })),
    ),
  })
  .pipe(namedFactSchema);

const moneyOfEntryRow = z
  .object({
    money_id: z.string(),
    kind: z.string(),
    amount: z.number(),
    class: z.string().nullable(),
    settled_entry_id: z.string().nullable(),
    undone_entry_id: z.string().nullable(),
  })
  .transform((row) => ({
    moneyId: row.money_id,
    kind: row.kind,
    amount: row.amount,
    class: row.class,
    settledEntryId: row.settled_entry_id,
    undoneEntryId: row.undone_entry_id,
  }));

const releasedGiftRow = z.strictObject({
  contribution_id: z.string().nullable(),
  release_id: z.string(),
  release_sequence: z.number(),
});

const releasedGiftOf = (row: z.infer<typeof releasedGiftRow>) => ({
  contributionId: row.contribution_id,
  releaseId: row.release_id,
  releaseSequence: row.release_sequence,
});

const entrySourceRow = z
  .object({
    event: z.string(),
    ...releasedGiftRow.shape,
    gift_entry_id: z.string().nullish(),
    returns_entry_id: z.string().nullish(),
    cost: costOfEntryRow.nullish(),
    payout: payoutOfEntryRow.nullish(),
    money: moneyOfEntryRow.nullish(),
    dates: refundDatesRow.nullish(),
    dispute: z
      .object({
        disputed: z.number(),
        of_the_gift: z.number(),
        above_the_gift: z.number(),
      })
      .transform((row) => ({
        disputed: row.disputed,
        ofTheGift: row.of_the_gift,
        aboveTheGift: row.above_the_gift,
      }))
      .nullish(),
  })
  .transform((row) => ({
    ...releasedGiftOf(row),
    event: row.event,
    giftEntryId: row.gift_entry_id ?? null,
    returnsEntryId: row.returns_entry_id ?? null,
    cost: row.cost ?? null,
    payout: row.payout ?? null,
    money: row.money ?? null,
    dates: row.dates ?? null,
    dispute: row.dispute ?? null,
  }))
  .or(releasedGiftRow.transform(releasedGiftOf));

const entryColumns = {
  entry_id: z.string(),
  entry_date: z.string(),
  entry_kind: z.string(),
  origin: z.string(),
  amount: z.number(),
  reason: z.string().nullable(),
  reference: z.string().nullable(),
  correction: z.string().nullable(),
  corrects_entry_id: z.string().nullable(),
  source: entrySourceRow.nullable(),
  posted_at: z.string(),
  posted_by_name: z.string().nullable(),
};

const wordsOf = (row: z.infer<z.ZodObject<typeof entryColumns>>) => ({
  entryId: row.entry_id,
  entryDate: row.entry_date,
  entryKind: row.entry_kind,
  origin: row.origin,
  amountCents: row.amount,
  reason: row.reason,
  reference: row.reference,
  correction: row.correction,
  correctsEntryId: row.corrects_entry_id,
  source: row.source,
  postedAt: row.posted_at,
  postedByName: row.posted_by_name,
});

export const accountingEntriesRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    state: z.string(),
    today: z.string(),
    activity_location: z.string(),
    roles_by_hand: z.record(z.string(), z.array(z.string())),
    entries: z.array(
      z
        .object({
          ...entryColumns,
          corrected_by_entry_id: z.string().nullable(),
          expenses: z.array(expenseRow),
        })
        .transform((row) => ({
          ...wordsOf(row),
          correctedByEntryId: row.corrected_by_entry_id,
          expenses: row.expenses,
        })),
    ),
    more: z.boolean(),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    state: row.state,
    today: row.today,
    activityLocation: row.activity_location,
    rolesByHand: Object.entries(row.roles_by_hand).map(
      ([accountRole, donorRestrictions]) => ({
        accountRole,
        donorRestrictions,
      }),
    ),
    entries: row.entries,
    more: row.more,
  }))
  .pipe(accountingEntriesSchema);

const shownColumns = {
  lines: z.array(
    z
      .object({
        ordinal: z.number(),
        account_number: z.string().nullable(),
        account_name: z.string().nullable(),
        fund_id: z.string().nullish(),
        fund_name: z.string().nullable(),
        toward_missionary: z.boolean(),
        donor_restriction: z.string().nullable(),
        restriction_key: z.string().nullish(),
        expense_function: z.string().nullable(),
        activity_region: z.string().nullable(),
        evidence_entry_id: z.string().nullish(),
        evidence_entry_date: z.string().nullish(),
        evidence_on: z.string().nullish(),
        debit_amount: z.number().nullable(),
        credit_amount: z.number().nullable(),
      })
      .transform((row) => ({
        ordinal: row.ordinal,
        accountNumber: row.account_number,
        accountName: row.account_name,
        ...(row.fund_id !== undefined && { fundId: row.fund_id }),
        fundName: row.fund_name,
        towardMissionary: row.toward_missionary,
        donorRestriction: row.donor_restriction,
        ...(row.restriction_key !== undefined && {
          restrictionKey: row.restriction_key,
        }),
        ...((row.evidence_entry_id !== undefined ||
          row.evidence_on !== undefined) && {
          evidence:
            row.evidence_entry_id === null && row.evidence_on === null
              ? null
              : {
                  entryId: row.evidence_entry_id ?? null,
                  entryDate: row.evidence_entry_date ?? null,
                  day: row.evidence_on ?? null,
                },
        }),
        expenseFunction: row.expense_function,
        activityRegion: row.activity_region,
        debitCents: row.debit_amount,
        creditCents: row.credit_amount,
      })),
  ),
  funds: z.array(
    z
      .object({
        fund_id: z.string(),
        fund_name: z.string().nullable(),
        debit_amount: z.number(),
        credit_amount: z.number(),
      })
      .transform((row) => ({
        fundId: row.fund_id,
        fundName: row.fund_name,
        debitCents: row.debit_amount,
        creditCents: row.credit_amount,
      })),
  ),
};

export const entryDetailRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    ...entryColumns,
    ...shownColumns,
    journal_import: z
      .object({
        source: z.string(),
        version: z.number(),
        imported_at: z.string(),
        imported_by_name: z.string().nullable(),
      })
      .nullish(),
    named: namedFactRow.nullish(),
    corrected_by: z
      .object({ entry_id: z.string(), correction: z.string() })
      .transform((row) => ({
        entryId: row.entry_id,
        correction: row.correction,
      }))
      .nullable(),
    loan_id: z.guid().optional(),
    content_sha256: z.string(),
  })
  .transform((row) => {
    const detail = {
      ...wordsOf(row),
      ...(row.named && { named: row.named }),
      legalEntityId: row.legal_entity_id,
      lines: row.lines,
      funds: row.funds,
      correctedBy: row.corrected_by,
      ...(row.loan_id && { loanId: row.loan_id }),
      contentSha256: row.content_sha256,
    };

    if (!row.journal_import) {
      return detail;
    }

    return {
      ...detail,
      journalImport: {
        source: row.journal_import.source,
        version: row.journal_import.version,
        importedAt: row.journal_import.imported_at,
        importedByName: row.journal_import.imported_by_name,
      },
    };
  })
  .pipe(entryDetailSchema);

const foundRefusal = z.object({
  reason: z.string(),
  line: z.number().optional(),
  fund_id: z.string().optional(),
  entry_id: z.string().optional(),
  amount: z.number().nullish(),
  imported: z.boolean().optional(),
  reference: z.string().optional(),
  match: z.enum(["amounts", "payment", "reference"]).optional(),
  bank_account: z.string().nullish(),
  end_date: z.string().optional(),
});

const refusalOf = ({
  line,
  fund_id: fundId,
  entry_id: entryId,
  amount,
  bank_account: bankAccount,
  end_date: endDate,
  ...details
}: z.infer<typeof foundRefusal>) => ({
  ...details,
  line: line ?? null,
  fundId: fundId ?? null,
  entryId: entryId ?? null,
  ...(amount !== undefined && { amountCents: amount }),
  ...(bankAccount !== undefined && {
    reconciled:
      bankAccount === null || endDate === undefined
        ? null
        : { bankAccount, endDate },
  }),
});

const previewColumns = {
  outcome: z.literal("found"),
  preview_sha256: z.string().nullable(),
  amount: z.number().nullable(),
  ...shownColumns,
};

const previewOf = (row: z.infer<z.ZodObject<typeof previewColumns>>) => ({
  previewSha256: row.preview_sha256,
  amountCents: row.amount,
  lines: row.lines,
  funds: row.funds,
});

export const entryPreviewRow = z
  .object({
    ...previewColumns,
    restricted_amount: z.number().nullable().optional(),
    refusals: z.array(foundRefusal.transform(refusalOf)),
  })
  .transform((row) => ({
    ...(row.restricted_amount !== undefined && {
      restrictedAmountCents: row.restricted_amount,
    }),
    ...previewOf(row),
    refusals: row.refusals,
  }))
  .pipe(entryPreviewSchema);

export const namedPreviewRow = z
  .object({
    ...previewColumns,
    refusals: z.array(
      foundRefusal
        .extend({ part: z.number().optional(), gift_id: z.string().optional() })
        .transform((row) => ({
          ...refusalOf(row),
          part: row.part ?? null,
          giftId: row.gift_id ?? null,
        })),
    ),
    standing: z.array(
      z
        .object({
          part: z.number(),
          account_role: z.string(),
          fund_id: z.string(),
          fund_name: z.string().nullable(),
          now: z.number(),
          after: z.number(),
        })
        .transform((row) => ({
          part: row.part,
          kind: row.account_role,
          fundId: row.fund_id,
          fundName: row.fund_name,
          nowCents: row.now,
          afterCents: row.after,
        })),
    ),
    named: namedFactRow.nullable(),
  })
  .transform((row) => ({
    ...previewOf(row),
    refusals: row.refusals,
    standing: row.standing,
    named: row.named,
  }))
  .pipe(namedPreviewSchema);

export const entryPostedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    entry_id: z.string(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    entryId: row.entry_id,
  }))
  .pipe(entryPostedSchema);

export const entryRefusedRow = z
  .object({
    outcome: z.literal("refused"),
    reason: entryRefusalSchema,
    refusals: z.array(z.object({ line: z.number().optional() })).default([]),
  })
  .transform(({ reason, refusals }) => ({ reason, line: refusals[0]?.line }));
