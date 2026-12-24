import { z } from "zod";

import { policyBlockSchema } from "./answer";
import {
  donorRestrictionSchema,
  expenseFunctionSchema,
} from "./entries-answer";
import { ACCOUNT_ROLES, nativeChoicesSchema } from "./native-choices";
import { periodStateSchema } from "./periods-answer";

export const ACCOUNT_CLASSES = [
  "asset",
  "liability",
  "net_assets",
  "revenue",
  "reduction_of_contributions",
  "reclassification",
  "expense",
] as const;

export type AccountClass = (typeof ACCOUNT_CLASSES)[number];

const cents = z.number().int();

const accountRoleSchema = z.enum(ACCOUNT_ROLES);

export type AccountRole = z.infer<typeof accountRoleSchema>;

const reportMonthSchema = z.object({
  periodStart: z.iso.date(),
  periodEnd: z.iso.date(),
  fiscalYearStart: z.iso.date(),
  state: periodStateSchema,
  outOfDate: z.boolean(),
});

export type ReportMonth = z.infer<typeof reportMonthSchema>;

const markSchema = z.object({
  entryId: z.string().nullable(),
  entries: z.number().int().nonnegative(),
});

export type ReportMark = z.infer<typeof markSchema>;

const reportAccountSchema = z.object({
  accountId: z.string(),
  accountRole: accountRoleSchema,
  number: z.string(),
  name: z.string(),
  retired: z.boolean(),
});

export type ReportAccount = z.infer<typeof reportAccountSchema>;

const reportFundSchema = z.object({
  fundId: z.string(),
  name: z.string().nullable(),
  closed: z.boolean(),
});

export type ReportFund = z.infer<typeof reportFundSchema>;

const heldFigureSchema = z.object({
  accountId: z.string(),
  fundId: z.string(),
  donorRestriction: donorRestrictionSchema,
  expenseFunction: expenseFunctionSchema.nullable(),
  beforeCents: cents,
  debitCents: cents.nonnegative(),
  creditCents: cents.nonnegative(),
});

export type HeldFigure = z.infer<typeof heldFigureSchema>;

const placeSchema = z.object({
  legalEntityId: z.string(),
  openingDate: z.iso.date(),
  months: z.array(reportMonthSchema),
});

export const accountingReportSchema = placeSchema.extend({
  firstMonth: z.iso.date(),
  lastMonth: z.iso.date(),
  mark: markSchema,
  cashDefinition: nativeChoicesSchema.shape.cash_definition,
  roles: z.array(
    z.object({
      accountRole: accountRoleSchema,
      accountClass: z.enum(ACCOUNT_CLASSES),
    }),
  ),
  accounts: z.array(reportAccountSchema),
  funds: z.array(reportFundSchema),
  designations: z.array(
    z.object({
      designationId: z.string(),
      name: z.string(),
      amountCents: cents.positive(),
    }),
  ),
  figures: z.array(heldFigureSchema),
});

export type AccountingReport = z.infer<typeof accountingReportSchema>;

export const beforeOpeningSchema = placeSchema;

export type BeforeOpening = z.infer<typeof beforeOpeningSchema>;

export const reportAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), report: accountingReportSchema }),
  z.object({
    state: z.literal("before_opening"),
    books: beforeOpeningSchema,
  }),
  z.object({ state: z.literal("books_not_started") }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type ReportAnswer = z.infer<typeof reportAnswerSchema>;

export const REPORT_REFUSALS = [
  "month_unknown",
  "months_not_in_one_year",
  "figure_unknown",
  "entry_unknown",
  "report_changed",
] as const;

export type ReportRefusal = (typeof REPORT_REFUSALS)[number];

export const REPORT_REFUSED: Record<ReportRefusal, string> = {
  month_unknown: "Your books don’t have this month yet. Choose another one.",
  months_not_in_one_year:
    "Choose months of one fiscal year, the first one before the last.",
  figure_unknown: "This account or fund isn’t in these books.",
  entry_unknown: "This entry isn’t in these books.",
  report_changed:
    "Your books changed since this report was read. Read the report again.",
};

export interface Behind {
  firstDay?: string;
  lastDay?: string;
  accountRoles?: readonly AccountRole[];
  accountId?: string;
  fundId?: string;
  donorRestriction?: HeldFigure["donorRestriction"];
  expenseFunction?: NonNullable<HeldFigure["expenseFunction"]>;
}

const reportLineSchema = z.object({
  entryId: z.string(),
  ordinal: z.number().int().positive(),
  entryDate: z.iso.date(),
  entryKind: z.string(),
  origin: z.enum(["by_hand", "opening", "source_fact"]),
  correction: z.enum(["reversal", "adjustment"]).nullable(),
  accountId: z.string(),
  accountNumber: z.string(),
  accountName: z.string(),
  fundId: z.string(),
  fundName: z.string().nullable(),
  donorRestriction: donorRestrictionSchema,
  expenseFunction: expenseFunctionSchema.nullable(),
  debitCents: cents.positive().nullable(),
  creditCents: cents.positive().nullable(),
});

export type ReportLine = z.infer<typeof reportLineSchema>;

export const linesQuery = (
  { mark, lastMonth }: Pick<AccountingReport, "mark" | "lastMonth">,
  { accountRoles, ...behind }: Behind,
  after?: Pick<ReportLine, "entryId" | "ordinal">,
) => ({
  ...behind,
  lastMonth,
  markEntryId: mark.entryId ?? undefined,
  markEntries: String(mark.entries),
  accountRoles: accountRoles?.join(","),
  afterEntryId: after?.entryId,
  afterOrdinal: after && String(after.ordinal),
});

export const reportLinesSchema = z.object({
  legalEntityId: z.string(),
  newer: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
  debitCents: cents.nonnegative(),
  creditCents: cents.nonnegative(),
  lines: z.array(reportLineSchema),
  more: z.boolean(),
});

export type ReportLines = z.infer<typeof reportLinesSchema>;

export const reportLinesAnswerSchema = z.object({ page: reportLinesSchema });

export type ReportLinesAnswer = z.infer<typeof reportLinesAnswerSchema>;

const count = z.number().int().nonnegative();

export const reportGapsSchema = z.object({
  legalEntityId: z.string(),
  entries: count,
  openingRecorded: z.boolean(),
  giftsNotReleased: count,
  giftsReleased: count,
  termsNotDecided: count,
  giftsWithoutTerms: count,
  sharedCostMonths: count,
  activityLocation: nativeChoicesSchema.shape.foreign_activity_location,
});

export type ReportGaps = z.infer<typeof reportGapsSchema>;

export const reportGapsAnswerSchema = z.object({ gaps: reportGapsSchema });

export type ReportGapsAnswer = z.infer<typeof reportGapsAnswerSchema>;
