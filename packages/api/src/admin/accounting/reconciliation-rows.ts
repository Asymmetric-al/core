import { z } from "zod";

import {
  bankEvidenceSchema,
  bankLedgerLinkedSchema,
  bankMatchSchema,
  bankSideSchema,
  bookSideSchema,
  finishedReconciliationSchema,
  matchMembersSchema,
  reconciliationChangedSchema,
  reconciliationFiguresSchema,
  reconciliationListSchema,
  reconciliationRefusalSchema,
  reconciliationSchema,
  reconciliationsSchema,
} from "./reconciliation-answer";

const ledgerAccountRow = z
  .object({
    account_id: z.string(),
    number: z.string().nullable(),
    name: z.string(),
    is_retired: z.boolean(),
    has_lines: z.boolean().optional(),
    opening_book_balance: z.number(),
  })
  .transform((row) => ({
    accountId: row.account_id,
    number: row.number,
    name: row.name,
    isRetired: row.is_retired,
    ...(row.has_lines !== undefined && { hasLines: row.has_lines }),
    openingBookCents: row.opening_book_balance,
  }));

const listedRow = z
  .object({
    reconciliation_id: z.string(),
    number: z.number(),
    end_date: z.string(),
    closing_balance: z.number(),
    state: z.string(),
    evidence_changed: z.boolean(),
    evidence_accepted: z.boolean().optional(),
    earlier_changed_to: z.string().nullable(),
    changed_at: z.string(),
    changed_by_name: z.string().nullable(),
  })
  .transform((row) => ({
    reconciliationId: row.reconciliation_id,
    number: row.number,
    endDate: row.end_date,
    closingCents: row.closing_balance,
    state: row.state,
    evidenceChanged: row.evidence_changed,
    ...(row.evidence_accepted !== undefined && {
      evidenceAccepted: row.evidence_accepted,
    }),
    earlierChangedTo: row.earlier_changed_to,
    changedAt: row.changed_at,
    changedByName: row.changed_by_name,
  }));

const bankAccountRow = z
  .object({
    bank_account_id: z.string(),
    label: z.string(),
    last4: z.string().nullable(),
    currency: z.string(),
    link_revision: z.number(),
    account_id: z.string().nullable(),
    reconciliations: z.array(listedRow),
  })
  .transform((row) => ({
    bankAccountId: row.bank_account_id,
    label: row.label,
    last4: row.last4,
    currency: row.currency,
    linkRevision: row.link_revision,
    accountId: row.account_id,
    reconciliations: row.reconciliations,
  }));

export const reconciliationsRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    today: z.string(),
    opening_date: z.string(),
    has_opening: z.boolean(),
    may_work: z.boolean(),
    two_people: z.boolean(),
    two_people_over: z.number().nullable(),
    ledger_accounts: z.array(ledgerAccountRow),
    bank_accounts: z.array(bankAccountRow),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    today: row.today,
    openingDate: row.opening_date,
    hasOpening: row.has_opening,
    mayWork: row.may_work,
    twoPeople: row.two_people,
    twoPeopleOverCents: row.two_people_over,
    ledgerAccounts: row.ledger_accounts,
    bankAccounts: row.bank_accounts,
  }))
  .pipe(reconciliationsSchema);

const fundShareRow = z
  .object({
    fund_id: z.string(),
    fund_name: z.string().nullable(),
    amount: z.number(),
  })
  .transform((row) => ({
    fundId: row.fund_id,
    fundName: row.fund_name,
    amountCents: row.amount,
  }));

const figuresRow = z
  .object({
    starts_on: z.string(),
    end_date: z.string(),
    balance_before: z.number(),
    closing_balance: z.number(),
    has_opening: z.boolean(),
    opening_book_balance: z.number(),
    opening_items: z.number(),
    opening_off: z.number(),
    rows: z.number(),
    rows_total: z.number(),
    rows_in: z.number(),
    rows_out: z.number(),
    rows_open: z.number(),
    rows_open_total: z.number(),
    rows_pending: z.number(),
    matches_broken: z.number(),
    bank_off: z.number(),
    cleared_total: z.number(),
    books_off: z.number(),
    lines_open: z.number(),
    lines_open_in: z.number(),
    lines_open_out: z.number(),
    book_balance: z.number(),
    funds: z.array(fundShareRow),
    refusals: z.array(z.string()),
  })
  .transform((row) => ({
    startsOn: row.starts_on,
    endDate: row.end_date,
    beforeCents: row.balance_before,
    closingCents: row.closing_balance,
    hasOpening: row.has_opening,
    openingBookCents: row.opening_book_balance,
    openingItemsCents: row.opening_items,
    openingOffCents: row.opening_off,
    rows: row.rows,
    rowsCents: row.rows_total,
    rowsInCents: row.rows_in,
    rowsOutCents: row.rows_out,
    rowsOpen: row.rows_open,
    rowsOpenCents: row.rows_open_total,
    rowsPending: row.rows_pending,
    matchesBroken: row.matches_broken,
    bankOffCents: row.bank_off,
    clearedCents: row.cleared_total,
    booksOffCents: row.books_off,
    linesOpen: row.lines_open,
    linesOpenInCents: row.lines_open_in,
    linesOpenOutCents: row.lines_open_out,
    bookCents: row.book_balance,
    funds: row.funds,
    refusals: row.refusals,
  }))
  .pipe(reconciliationFiguresSchema);

const openingItemRow = z
  .object({
    open_item_id: z.string(),
    date: z.string(),
    reference: z.string(),
    amount: z.number(),
    missing_from: z.string().nullish(),
  })
  .transform((row) => ({
    openItemId: row.open_item_id,
    date: row.date,
    reference: row.reference,
    amountCents: row.amount,
    ...(row.missing_from !== undefined && { missingFrom: row.missing_from }),
  }));

const eventRow = z
  .object({
    sequence: z.number(),
    event: z.string(),
    reason: z.string(),
    recorded_at: z.string(),
    recorded_by_name: z.string().nullable(),
  })
  .transform((row) => ({
    sequence: row.sequence,
    event: row.event,
    reason: row.reason,
    recordedAt: row.recorded_at,
    recordedByName: row.recorded_by_name,
  }));

export const evidenceChangeRow = z
  .object({
    observation_id: z.string(),
    change: z.string(),
    date: z.string(),
    amount: z.number(),
    description: z.string().nullable(),
  })
  .transform((row) => ({
    observationId: row.observation_id,
    change: row.change,
    date: row.date,
    amountCents: row.amount,
    description: row.description,
  }));

const proposalRow = z
  .object({
    observation_id: z.string(),
    entry_id: z.string().nullable(),
    ordinal: z.number().nullable(),
    open_item_id: z.string().nullable(),
    amount: z.number(),
    bank_date: z.string(),
    book_date: z.string(),
    same_reference: z.boolean(),
    bank_text: z.string().nullable(),
    bank_reference: z.string().nullable(),
    book_text: z.string().nullable(),
    book_reference: z.string().nullable(),
  })
  .transform((row) => ({
    observationId: row.observation_id,
    entryId: row.entry_id,
    ordinal: row.ordinal,
    openItemId: row.open_item_id,
    amountCents: row.amount,
    bankDate: row.bank_date,
    bookDate: row.book_date,
    sameReference: row.same_reference,
    bankText: row.bank_text,
    bankReference: row.bank_reference,
    bookText: row.book_text,
    bookReference: row.book_reference,
  }));

export const reconciliationRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    today: z.string(),
    may_work: z.boolean(),
    reconciliation_id: z.string(),
    bank_account_id: z.string(),
    bank_label: z.string(),
    bank_last4: z.string().nullable(),
    account_id: z.string(),
    account_number: z.string().nullable(),
    account_name: z.string(),
    number: z.number(),
    state: z.string(),
    revision: z.number(),
    changed_at: z.string(),
    changed_by_name: z.string().nullable(),
    can_reopen: z.boolean(),
    earlier_changed_to: z.string().nullable(),
    earlier_changed_state: z.string().nullable(),
    match_to_take_apart: z
      .object({
        reconciliation_id: z.string(),
        end_date: z.string(),
        state: z.string(),
      })
      .transform((one) => ({
        reconciliationId: one.reconciliation_id,
        endDate: one.end_date,
        state: one.state,
      }))
      .nullable(),
    broken_matches: z.array(z.string()),
    figures: figuresRow,
    opening_list: z.array(openingItemRow),
    events: z.array(eventRow),
    evidence_changes: z.array(evidenceChangeRow),
    proposals: z.object({
      total: z.number(),
      shown: z.array(proposalRow),
      pending_near: z.boolean(),
    }),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    today: row.today,
    mayWork: row.may_work,
    reconciliationId: row.reconciliation_id,
    bankAccountId: row.bank_account_id,
    bankLabel: row.bank_label,
    bankLast4: row.bank_last4,
    accountId: row.account_id,
    accountNumber: row.account_number,
    accountName: row.account_name,
    number: row.number,
    state: row.state,
    revision: row.revision,
    changedAt: row.changed_at,
    changedByName: row.changed_by_name,
    canReopen: row.can_reopen,
    earlierChangedTo: row.earlier_changed_to,
    earlierChangedState: row.earlier_changed_state,
    matchToTakeApart: row.match_to_take_apart,
    brokenMatches: row.broken_matches,
    figures: row.figures,
    openingList: row.opening_list,
    events: row.events,
    evidenceChanges: row.evidence_changes,
    proposals: {
      total: row.proposals.total,
      shown: row.proposals.shown,
      pendingNear: row.proposals.pending_near,
    },
  }))
  .pipe(reconciliationSchema);

const bankSideRow = z
  .object({
    observation_id: z.string(),
    date: z.string(),
    amount: z.number(),
    description: z.string().nullable(),
    reference: z.string().nullable(),
    counts: z.boolean(),
    is_pending: z.boolean(),
    match_id: z.string().nullable(),
    line_after: z.string().nullable(),
  })
  .transform((row) => ({
    observationId: row.observation_id,
    date: row.date,
    amountCents: row.amount,
    description: row.description,
    reference: row.reference,
    counts: row.counts,
    isPending: row.is_pending,
    matchId: row.match_id,
    lineAfter: row.line_after,
  }))
  .pipe(bankSideSchema);

const bookSideRow = z
  .object({
    entry_id: z.string().nullable(),
    ordinal: z.number().nullable(),
    open_item_id: z.string().nullable(),
    date: z.string(),
    amount: z.number(),
    reference: z.string().nullable(),
    reason: z.string().nullable(),
    origin: z.string().nullable(),
    fund_name: z.string().nullable(),
    match_id: z.string().nullable(),
    is_matched_later: z.boolean(),
    open_in_entry: z.number(),
  })
  .transform((row) => ({
    entryId: row.entry_id,
    ordinal: row.ordinal,
    openItemId: row.open_item_id,
    date: row.date,
    amountCents: row.amount,
    reference: row.reference,
    reason: row.reason,
    origin: row.origin,
    fundName: row.fund_name,
    matchId: row.match_id,
    isMatchedLater: row.is_matched_later,
    openInEntry: row.open_in_entry,
  }))
  .pipe(bookSideSchema);

const membersRow = z
  .array(
    z
      .object({
        is_bank: z.boolean(),
        entry_id: z.string().nullable(),
        date: z.string().nullable(),
        amount: z.number().nullable(),
        text: z.string().nullable(),
        counts: z.boolean(),
      })
      .transform((row) => ({
        isBank: row.is_bank,
        entryId: row.entry_id,
        date: row.date,
        amountCents: row.amount,
        text: row.text,
        counts: row.counts,
      })),
  )
  .pipe(matchMembersSchema);

const matchRow = z
  .object({
    match_id: z.string(),
    is_broken: z.boolean(),
    members: membersRow,
  })
  .transform((row) => ({
    matchId: row.match_id,
    isBroken: row.is_broken,
    members: row.members,
  }))
  .pipe(bankMatchSchema);

const pageRow = {
  outcome: z.literal("found"),
  revision: z.number(),
  total: z.number(),
};

type Listed = z.input<typeof reconciliationListSchema>;

export const reconciliationListRows = {
  bank: z
    .object({ ...pageRow, items: z.array(bankSideRow) })
    .transform(({ outcome: _, ...row }): Listed => ({ ...row, list: "bank" }))
    .pipe(reconciliationListSchema),
  books: z
    .object({ ...pageRow, items: z.array(bookSideRow) })
    .transform(({ outcome: _, ...row }): Listed => ({ ...row, list: "books" }))
    .pipe(reconciliationListSchema),
  matches: z
    .object({ ...pageRow, items: z.array(matchRow) })
    .transform(({ outcome: _, ...row }): Listed => ({
      ...row,
      list: "matches",
    }))
    .pipe(reconciliationListSchema),
};

const openRow = z
  .object({
    entry_id: z.string().nullable(),
    open_item_id: z.string().nullable(),
    date: z.string(),
    amount: z.number(),
    reference: z.string().nullable(),
    reason: z.string().nullable(),
  })
  .transform((row) => ({
    entryId: row.entry_id,
    openItemId: row.open_item_id,
    date: row.date,
    amountCents: row.amount,
    reference: row.reference,
    reason: row.reason,
  }));

export const finishedReconciliationRow = z
  .object({
    outcome: z.literal("found"),
    reconciliation_id: z.string(),
    sequence: z.number(),
    recorded_at: z.string(),
    recorded_by_name: z.string().nullable(),
    figures: figuresRow,
    opening_list: z.array(openingItemRow),
    open_total: z.number(),
    open_list: z.array(openRow),
    matches_total: z.number(),
    matches: z.array(membersRow),
  })
  .transform((row) => ({
    reconciliationId: row.reconciliation_id,
    sequence: row.sequence,
    recordedAt: row.recorded_at,
    recordedByName: row.recorded_by_name,
    figures: row.figures,
    openingList: row.opening_list,
    openTotal: row.open_total,
    openList: row.open_list,
    matchesTotal: row.matches_total,
    matches: row.matches,
  }))
  .pipe(finishedReconciliationSchema);

const settledRow = { outcome: z.enum(["applied", "exact_replay"]) };

export const bankLedgerLinkedRow = z
  .object({
    ...settledRow,
    bank_account_id: z.string(),
    revision: z.number(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    bankAccountId: row.bank_account_id,
    revision: row.revision,
  }))
  .pipe(bankLedgerLinkedSchema);

export const bankEvidenceRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    reconciliation_id: z.string(),
    revision: z.number(),
    state: z.string(),
    closed_month: z.string().nullable(),
    may_accept: z.boolean(),
    is_accepted: z.boolean(),
    changes_sha256: z.string(),
    items: z.array(evidenceChangeRow),
    found: z.number(),
    exceptions: z.array(
      z
        .object({
          sequence: z.number(),
          reason: z.string(),
          accepted_at: z.string(),
          accepted_by_name: z.string().nullable(),
          command_id: z.string(),
          counts_now: z.boolean(),
        })
        .transform((row) => ({
          sequence: row.sequence,
          reason: row.reason,
          acceptedAt: row.accepted_at,
          acceptedByName: row.accepted_by_name,
          commandId: row.command_id,
          countsNow: row.counts_now,
        })),
    ),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    reconciliationId: row.reconciliation_id,
    revision: row.revision,
    state: row.state,
    closedMonth: row.closed_month,
    mayAccept: row.may_accept,
    isAccepted: row.is_accepted,
    changesSha256: row.changes_sha256,
    items: row.items,
    found: row.found,
    exceptions: row.exceptions,
  }))
  .pipe(bankEvidenceSchema);

export const reconciliationChangedRow = z
  .object({
    ...settledRow,
    reconciliation_id: z.string(),
    revision: z.number(),
    matches_undone: z.number().default(0),
  })
  .transform((row) => ({
    outcome: row.outcome,
    reconciliationId: row.reconciliation_id,
    revision: row.revision,
    matchesUndone: row.matches_undone,
  }))
  .pipe(reconciliationChangedSchema);

export const reconciliationRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: reconciliationRefusalSchema,
});

export const booksNotStartedRow = z.object({
  outcome: z.literal("refused"),
  reason: z.literal("books_not_started"),
});
