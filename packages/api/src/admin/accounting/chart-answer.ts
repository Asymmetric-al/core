import { z } from "zod";

import { BOOKS_REASON_LIMIT, BOOKS_STATES, policyBlockSchema } from "./answer";
import { ACCOUNT_ROLES, nativeChoiceSchema } from "./native-choices";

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

const accountKindSchema = z.object({
  accountRole: z.enum(ACCOUNT_ROLES),
  accountClass: z.enum(ACCOUNT_CLASSES),
  normalSide: z.enum(["debit", "credit"]),
  donorRestrictions: z.array(
    z.enum([
      "with_donor_restrictions",
      "without_donor_restrictions",
      "not_applicable",
    ]),
  ),
  several: z.boolean(),
  starterNumber: z.string(),
  starterName: z.string(),
});

export type AccountKind = z.infer<typeof accountKindSchema>;

const accountSchema = z.object({
  accountId: z.string(),
  accountRole: z.enum(ACCOUNT_ROLES),
  number: z.string(),
  name: z.string(),
  revision: z.number().int().positive(),
  retiredAt: z.string().nullable(),
  kindIsFixed: z.boolean(),
  fixedByBankAccount: z.string().nullable().default(null),
});

export type Account = z.infer<typeof accountSchema>;

const designationSchema = z.object({
  designationId: z.string(),
  revision: z.number().int().positive(),
  name: z.string(),
  amountCents: z.number().int().nonnegative(),
  decidedBy: z.string(),
  decidedOn: z.iso.date(),
  reason: z.string(),
  recordedAt: z.string(),
  recordedByName: z.string().nullable(),
});

export type Designation = z.infer<typeof designationSchema>;

const fundSchema = z.object({
  fundId: z.string(),
  name: z.string(),
  restrictionClass: z.enum(["unrestricted", "purpose_restricted"]),
  isActive: z.boolean(),
});

export type ShownFund = z.infer<typeof fundSchema>;

export const accountingChartSchema = z.object({
  legalEntityId: z.string(),
  state: z.enum(BOOKS_STATES),
  today: z.iso.date(),
  kinds: z.array(accountKindSchema),
  accounts: z.array(accountSchema),
  designations: z.array(designationSchema),
  designatedCents: z.string().regex(/^\d+$/u),
  funds: z.array(fundSchema),
  feeCoverFund: fundSchema.omit({ restrictionClass: true }).nullable(),
  policy: z
    .object({
      confirmed: z.boolean(),
      notDecided: z.array(nativeChoiceSchema),
    })
    .nullable(),
});

export type AccountingChart = z.infer<typeof accountingChartSchema>;

export const accountingChartAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), chart: accountingChartSchema }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type AccountingChartAnswer = z.infer<typeof accountingChartAnswerSchema>;

export const chartRefusalSchema = z.enum([
  "books_not_started",
  "reason_missing",
  "reason_too_long",
  "nothing_changed",
  "account_retired",
  "role_unknown",
  "role_needs_account",
  "role_has_account",
  "account_holds_money",
  "role_is_fixed",
  "account_number_invalid",
  "account_name_invalid",
  "account_number_taken",
  "designation_ended",
  "designation_name_invalid",
  "designation_amount_invalid",
  "decided_by_invalid",
  "decided_on_invalid",
  "decided_on_in_the_future",
  "decided_on_before_the_last",
]);

export type ChartRefusal = z.infer<typeof chartRefusalSchema>;

export const CHART_REFUSED: Record<ChartRefusal, string> = {
  books_not_started: "Asym doesn’t keep the books of this legal entity.",
  reason_missing: "Give a reason.",
  reason_too_long: `Keep the reason to ${BOOKS_REASON_LIMIT} characters or fewer.`,
  nothing_changed: "Nothing is different from what is there now.",
  account_retired: "This account is already retired.",
  role_unknown: "Choose what the account is for.",
  role_needs_account:
    "Your books need at least one account for this. Add another one first.",
  role_has_account:
    "Your books keep exactly one account for this. Change its number or name instead.",
  account_holds_money:
    "Your books still show money in this bank account, in all or in one of the funds. First move every fund’s balance to the account that has the money now. If you don’t know where it is, link the bank account under Reconciliation and finish its statement first.",
  role_is_fixed:
    "What an account is for can’t change once it is used or retired, or while a bank account is linked to it.",
  account_number_invalid:
    "Use 1 to 20 digits. You can put dots or hyphens between them.",
  account_name_invalid: "Give a name of 120 characters or fewer.",
  account_number_taken: "Another account already has this number.",
  designation_ended:
    "This designation has ended. Record a new one if the board sets money aside again.",
  designation_name_invalid: "Give a name of 120 characters or fewer.",
  designation_amount_invalid: "Enter an amount in dollars and cents.",
  decided_by_invalid: "Say who decided, in 200 characters or fewer.",
  decided_on_invalid: "Enter the day of the decision.",
  decided_on_in_the_future: "The day of the decision hasn’t come yet.",
  decided_on_before_the_last:
    "The day can’t be before the last decision about this designation.",
};

export const CHART_CHANGED =
  "Somebody else changed this first, so your request wasn’t used. Check what it says now.";

export const accountChangedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  accountId: z.string(),
  revision: z.number().int().positive(),
});

export type AccountChanged = z.infer<typeof accountChangedSchema>;

export const designationRecordedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  designationId: z.string(),
  revision: z.number().int().positive(),
});

export type DesignationRecorded = z.infer<typeof designationRecordedSchema>;
