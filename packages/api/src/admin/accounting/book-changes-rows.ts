import { z } from "zod";

import { bookChangesSchema } from "./book-changes-answer";
import {
  companyColumns,
  companyOf,
  signInColumns,
  signInOf,
} from "./connection-rows";

const heldRow = z.object({
  sequence: z.int().nullable(),
  family: z.string(),
  currency: z.string(),
  count: z.int(),
  amount: z.int(),
  late_count: z.int(),
  late_amount: z.int(),
});

const bookRow = z.object({
  sequence: z.int(),
  kind: z.string(),
  state: z.string(),
  first_day: z.string().nullable(),
  until_day: z.string().nullable(),
  reason: z.string().nullable(),
  decided_at: z.string().nullable(),
  decided_by_name: z.string().nullable(),
  company: z
    .object({ ...signInColumns, ...companyColumns })
    .transform((row) => ({ ...signInOf(row), ...companyOf(row) }))
    .nullable(),
});

const heldBy = (
  rows: readonly z.infer<typeof heldRow>[],
  sequence: number | null,
) =>
  rows.flatMap((row) =>
    row.sequence === sequence
      ? [
          {
            family: row.family,
            currency: row.currency,
            count: row.count,
            amount: row.amount,
            lateCount: row.late_count,
            lateAmount: row.late_amount,
          },
        ]
      : [],
  );

export const bookChangesRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    legal_entity_name: z.string(),
    today: z.string(),
    time_zone: z.string(),
    earliest_day: z.string(),
    latest_day: z.string(),
    current_sequence: z.int().nullable(),
    refusal: z.string().nullable(),
    books: z.array(bookRow),
    holds: z.array(heldRow),
    left_out: z.array(z.object({ reason: z.string(), count: z.int() })),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    legalEntityName: row.legal_entity_name,
    today: row.today,
    timeZone: row.time_zone,
    earliestDay: row.earliest_day,
    latestDay: row.latest_day,
    currentSequence: row.current_sequence,
    refusal: row.refusal,
    books: row.books.map((book) => ({
      sequence: book.sequence,
      kind: book.kind,
      state: book.state,
      firstDay: book.first_day,
      untilDay: book.until_day,
      reason: book.reason,
      decidedAt: book.decided_at,
      decidedByName: book.decided_by_name,
      company: book.company,
      holds: heldBy(row.holds, book.sequence),
    })),
    beforeBooks: heldBy(row.holds, null),
    leftOut: row.left_out,
  }))
  .pipe(bookChangesSchema);
