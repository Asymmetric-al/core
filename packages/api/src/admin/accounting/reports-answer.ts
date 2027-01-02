import { z } from "zod";

import { policyBlockSchema } from "./answer";
import { ENTRY_ORIGINS, donorRestrictionSchema } from "./entries-answer";
import { expenseFunctionSchema } from "./expense-answers";
import { ACCOUNT_ROLES, nativeChoicesSchema } from "./native-choices";
import { periodStateSchema } from "./periods-answer";

export const ACCOUNT_CLASSES = [
  "asset",
  "liability",
  "net_assets",
  "revenue",
  "reduction_of_contributions",
  "reclassification",
  "transfer",
  "expense",
] as const;

export type AccountClass = (typeof ACCOUNT_CLASSES)[number];

const cents = z.number().int();

const ACCOUNT_NUMBER = /^\d(?:[\d.-]{0,18}\d)?$/u;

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
  number: z.string().regex(ACCOUNT_NUMBER),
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

const reportDesignationSchema = z.object({
  designationId: z.string(),
  name: z.string(),
  amountCents: cents.positive(),
});

const heldFigureSchema = z.object({
  accountId: z.string(),
  fundId: z.string(),
  donorRestriction: donorRestrictionSchema,
  expenseFunction: expenseFunctionSchema.nullable(),
  beforeCents: cents.describe(
    "Debits minus credits in cents before the first month. A credit balance is negative. This is 0 when firstMonth equals openingDate because opening balances are dated that day.",
  ),
  debitCents: cents
    .nonnegative()
    .describe(
      "Total debits in cents during the selected months, including any opening balances when firstMonth equals openingDate.",
    ),
  creditCents: cents
    .nonnegative()
    .describe(
      "Total credits in cents during the selected months, including any opening balances when firstMonth equals openingDate.",
    ),
});

export type HeldFigure = z.infer<typeof heldFigureSchema>;

const placeSchema = z.object({
  legalEntityId: z.string(),
  openingDate: z.iso.date(),
  months: z.array(reportMonthSchema),
});

const BOOKS_CURRENCIES = ["usd"] as const;

const booksCurrencySchema = z.enum(BOOKS_CURRENCIES).optional();

export const accountingReportSchema = placeSchema.extend({
  currency: booksCurrencySchema.describe(
    "The currency of every amount in this report, as its three-letter code. Amounts are in cents of it.",
  ),
  firstMonth: z.iso.date(),
  lastMonth: z.iso.date(),
  periodRevision: z.number().int().nonnegative().optional(),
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
  designations: z.array(reportDesignationSchema),
  figures: z.array(heldFigureSchema),
});

export type AccountingReport = z.infer<typeof accountingReportSchema>;

export const beforeOpeningSchema = placeSchema;

export type BeforeOpening = z.infer<typeof beforeOpeningSchema>;

const WITHOUT_REPORT = [
  z.object({
    state: z.literal("before_opening"),
    books: beforeOpeningSchema,
  }),
  z.object({ state: z.literal("books_not_started") }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
] as const;

export const reportAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), report: accountingReportSchema }),
  ...WITHOUT_REPORT,
]);

export type ReportAnswer = z.infer<typeof reportAnswerSchema>;

const TYPED = { name: true } as const;

export const reportAnswerForAgentsSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("found"),
    report: accountingReportSchema.extend({
      accounts: z.array(reportAccountSchema.omit(TYPED)),
      funds: z.array(reportFundSchema.omit(TYPED)),
      designations: z.array(reportDesignationSchema.omit(TYPED)),
    }),
  }),
  ...WITHOUT_REPORT,
]);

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

export type Refusal =
  | { readonly reason: ReportRefusal }
  | { readonly reason: "before_opening"; readonly openingDate: string };

const dayFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

export const refusalInWords = (refusal: Refusal) =>
  refusal.reason === "before_opening"
    ? `Your books start on ${dayFormat.format(new Date(refusal.openingDate))}. Choose that month or a later one.`
    : REPORT_REFUSED[refusal.reason];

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
  origin: z.enum(ENTRY_ORIGINS),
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
  periodRevision: z.number().int().nonnegative().optional(),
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

export const reportGapsSchema = z
  .object({
    legalEntityId: z.string(),
    currency: booksCurrencySchema.describe(
      "The currency of these books, as its three-letter code. This answer holds counts and no amounts.",
    ),
    entries: count.describe(
      "Ledger entries from the opening through the last month, inclusive.",
    ),
    openingRecorded: z
      .boolean()
      .describe(
        "True when an entry records opening balances. False when a person approved opening these books at zero. Both are complete ways to start the books.",
      ),
    giftsNotReleased: count.describe(
      "Gifts still waiting for release to these books.",
    ),
    giftsChanged: count.describe(
      "Posted gifts with changes the books may not fully reflect, such as refunds or corrections. This count gives no amounts.",
    ),
    termsNotDecided: count.describe(
      "Sets of donor terms awaiting a decision. A single set can cover several gifts.",
    ),
    placedGiftsNotDecided: count
      .optional()
      .describe("Gifts placed by staff awaiting a decision by Fund."),
    giftsWithoutTerms: count.describe(
      "Gifts waiting because Asym cannot match them to a set of donor terms for a decision. These gifts are also included in giftsNotReleased.",
    ),
    sharedCostMonths: count.describe(
      "Months with shared costs still to divide.",
    ),
    sharedCostMonthStarts: z
      .array(z.iso.date())
      .optional()
      .describe(
        "The first day of each month with shared costs still to divide, newest first. At most the newest 24.",
      ),
    moreSharedCostMonths: z
      .boolean()
      .optional()
      .describe(
        "True when older months than the newest 24 also have shared costs still to divide, whichever page you are on. nextCursor brings the rest of those 24. For older ones, ask again with an earlier lastMonth.",
      ),
    feesNotReleased: count
      .optional()
      .describe(
        "Processing fees still waiting for release to these books. Absent when the confirmed rules don't record fees.",
      ),
    payoutsNotReleased: count
      .optional()
      .describe("Payout steps waiting for release to these books."),
    activityLocation:
      nativeChoicesSchema.shape.foreign_activity_location.describe(
        "Which place counts for activity abroad, where the work happened or where the money went. The organization may still need to decide.",
      ),
  })
  .refine(
    ({ placedGiftsNotDecided, feesNotReleased, payoutsNotReleased }) =>
      (placedGiftsNotDecided === undefined ||
        payoutsNotReleased !== undefined) &&
      (payoutsNotReleased === undefined || feesNotReleased !== undefined),
  );

export type ReportGaps = z.infer<typeof reportGapsSchema>;

export const reportGapsAnswerSchema = z.object({ gaps: reportGapsSchema });

export type ReportGapsAnswer = z.infer<typeof reportGapsAnswerSchema>;
