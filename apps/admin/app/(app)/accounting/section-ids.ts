export const SECTIONS = {
  bookCheck: "accounting-book-check",
  giftRules: "accounting-gift-rules",
  releases: "accounting-releases",
  refunds: "accounting-refunds",
  costs: "accounting-cost-releases",
  payouts: "accounting-payout-releases",
  processorMoney: "accounting-processor-money",
  periods: "accounting-periods",
  entries: "accounting-entries",
  restrictions: "accounting-restrictions",
} as const;

export type Section = keyof typeof SECTIONS;

export const LOAN_RULE_ID = "accounting-loan-rule";
