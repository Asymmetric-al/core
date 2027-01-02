import { z } from "zod";

import { costReviewSchema } from "./cost-releases-answer";
import {
  evidenceMonthColumns,
  evidenceReviewOf,
  evidenceReviewRow,
} from "./evidence-review-rows";
import { bookedEntryRow } from "./releases-rows";

const reviewedCostRow = z
  .object({
    cost_id: z.string(),
    component_id: z.string(),
    source_id: z.string().nullable(),
    source_kind: z.string().nullable(),
    class: z.string().nullable(),
    event: z.string().nullable(),
    role: z.string().nullable(),
    amount: z.number().nullable(),
    whole: z.number().nullable(),
    booked_before: z.number(),
    state: z.string(),
    reason: z.string().nullable(),
    by_hand: bookedEntryRow.optional(),
    happened_on: z.string(),
    recorded_on: z.string(),
    accounting_date: z.string().nullable(),
  })
  .transform((row) => ({
    costId: row.cost_id,
    componentId: row.component_id,
    sourceId: row.source_id,
    sourceKind: row.source_kind,
    class: row.class,
    event: row.event,
    accountRole: row.role,
    amount: row.amount,
    whole: row.whole,
    bookedBefore: row.booked_before,
    state: row.state,
    reason: row.reason,
    ...(row.by_hand !== undefined && { inTheWay: row.by_hand }),
    happenedOn: row.happened_on,
    recordedOn: row.recorded_on,
    accountingDate: row.accounting_date,
  }));

export const costReviewRow = evidenceReviewRow
  .extend({
    months: z.array(
      z
        .object({ ...evidenceMonthColumns, costs: z.number() })
        .transform(({ month_start: monthStart, ...month }) => ({
          monthStart,
          ...month,
        })),
    ),
    costs: z.array(reviewedCostRow),
  })
  .transform((row) => ({
    ...evidenceReviewOf(row),
    months: row.months,
    costs: row.costs,
  }))
  .pipe(costReviewSchema);
