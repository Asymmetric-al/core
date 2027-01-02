export const SECTIONS = {
  bookCheck: "accounting-book-check",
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
