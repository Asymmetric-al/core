import { z } from "zod";

import {
  bookCheckEndedSchema,
  bookCheckRefusalSchema,
  bookCheckSchema,
  bookPartCheckedSchema,
} from "./book-check-answer";

const findingRow = z
  .object({
    fault: z.string(),
    can_settle: z.boolean(),
    entry_id: z.string().nullish(),
    entry_date: z.string().nullish(),
    amount: z.number().nullish(),
    release_id: z.string().nullish(),
    posting_intent_id: z.string().nullish(),
    period_start: z.string().nullish(),
    to_state: z.string().nullish(),
    guard: z.string().nullish(),
    fund_id: z.string().nullish(),
    decision_id: z.string().nullish(),
  })
  .transform((row) => ({
    fault: row.fault,
    canSettle: row.can_settle,
    entryId: row.entry_id ?? null,
    entryDate: row.entry_date ?? null,
    amountCents: row.amount ?? null,
    releaseId: row.release_id ?? null,
    postingIntentId: row.posting_intent_id ?? null,
    periodStart: row.period_start ?? null,
    toState: row.to_state ?? null,
    guard: row.guard ?? null,
    fundId: row.fund_id ?? null,
    decisionId: row.decision_id ?? null,
  }));

const newestRow = z.object({
  entry_id: z.string(),
  entry_date: z.string(),
  amount: z.number(),
  posted_at: z.string(),
});

const newestOf = (row: z.infer<typeof newestRow>) => ({
  entryId: row.entry_id,
  entryDate: row.entry_date,
  amountCents: row.amount,
  postedAt: row.posted_at,
});

const resultRow = z.object({
  entries: z.number(),
  period_changes: z.number(),
  last_entry: newestRow
    .extend({ posted_by_name: z.string().nullable() })
    .transform((row) => ({
      ...newestOf(row),
      postedByName: row.posted_by_name,
    }))
    .nullable(),
  months: z.array(
    z
      .object({
        period_start: z.string(),
        state: z.string(),
        entries: z.number(),
        newest: newestRow.transform(newestOf).nullable(),
      })
      .transform((row) => ({
        periodStart: row.period_start,
        state: row.state,
        entries: row.entries,
        newest: row.newest,
      })),
  ),
  closed_month: z.string(),
  findings: z.array(findingRow),
  findings_total: z.number(),
  settled_before: z.number(),
  can_pass: z.boolean(),
});

const resultOf = (row: z.infer<typeof resultRow>) => ({
  entries: row.entries,
  periodChanges: row.period_changes,
  lastEntry: row.last_entry,
  months: row.months,
  closedMonth: row.closed_month,
  findings: row.findings,
  findingsTotal: row.findings_total,
  settledBefore: row.settled_before,
  canPass: row.can_pass,
});

export const bookCheckRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    state: z.string(),
    hold: z.string().nullable(),
    may_check: z.boolean(),
    progress: z
      .object({
        sequence: z.number(),
        entries: z.number(),
        checked: z.number(),
        last_entry_id: z.string().nullable(),
        complete: z.boolean(),
      })
      .nullable(),
    result: resultRow
      .extend({ result_sha256: z.string() })
      .transform((row) => ({
        ...resultOf(row),
        resultSha256: row.result_sha256,
      }))
      .nullable(),
    earlier: z.array(
      resultRow
        .extend({
          sequence: z.number(),
          ended: z.string(),
          reason: z.string().nullable(),
          recorded_at: z.string(),
          recorded_by_name: z.string().nullable(),
          command_id: z.string(),
        })
        .transform((row) => ({
          ...resultOf(row),
          sequence: row.sequence,
          ended: row.ended,
          reason: row.reason,
          recordedAt: row.recorded_at,
          recordedByName: row.recorded_by_name,
          commandId: row.command_id,
        })),
    ),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    state: row.state,
    hold: row.hold,
    mayCheck: row.may_check,
    progress: row.progress && {
      sequence: row.progress.sequence,
      entries: row.progress.entries,
      checked: row.progress.checked,
      lastEntryId: row.progress.last_entry_id,
      complete: row.progress.complete,
    },
    result: row.result,
    earlier: row.earlier,
  }))
  .pipe(bookCheckSchema);

export const bookPartCheckedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    sequence: z.number(),
    last_entry_id: z.string(),
    entries: z.number(),
    findings: z.number(),
    more: z.boolean(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    sequence: row.sequence,
    lastEntryId: row.last_entry_id,
    entries: row.entries,
    findings: row.findings,
    more: row.more,
  }))
  .pipe(bookPartCheckedSchema);

export const bookCheckEndedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    sequence: z.number(),
    ended: z.string(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    sequence: row.sequence,
    ended: row.ended,
  }))
  .pipe(bookCheckEndedSchema);

export const bookCheckRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: bookCheckRefusalSchema,
});
