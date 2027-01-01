export const BOOKS_TIME_ZONE = "America/New_York";

export function datePartsIn(zone = BOOKS_TIME_ZONE, at = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);

  const part = (type: Intl.DateTimeFormatPartTypes) => {
    const found = parts.find((entry) => entry.type === type)?.value;

    if (!found) {
      throw new Error(`Missing ${type} part for ${zone}`);
    }

    return found;
  };

  return {
    year: Number(part("year")),
    month: Number(part("month")),
    day: Number(part("day")),
  };
}

export function dateIn(zone = BOOKS_TIME_ZONE, at = new Date()) {
  const { year, month: current, day } = datePartsIn(zone, at);

  return `${String(year).padStart(4, "0")}-${String(current).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function month(offset: number, zone = BOOKS_TIME_ZONE) {
  const { year, month: current } = datePartsIn(zone);

  return new Date(Date.UTC(year, current - 1 + offset, 1))
    .toISOString()
    .slice(0, 10);
}

export const opensIn = (opening: string) => ({
  opening_date: opening,
  fiscal_year_first_month: Number(opening.slice(5, 7)),
});

export function dayAfter(day: string, days: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);

  return date.toISOString().slice(0, 10);
}

const MONTHS_OPEN = 2;

export const OPENING = month(-MONTHS_OPEN, "UTC");

export const OPENING_MONTH = opensIn(OPENING).fiscal_year_first_month;

export const LAST_OPENING = month(-MONTHS_OPEN - 12, "UTC");

export const NEXT_OPENING = month(-MONTHS_OPEN + 12, "UTC");

export const AFTER_NEXT_OPENING = month(-MONTHS_OPEN + 24, "UTC");

export const CHART = [
  { account_role: "bank", number: "1000", name: "Bank account" },
  {
    account_role: "undeposited_funds",
    number: "1050",
    name: "Undeposited funds",
  },
  {
    account_role: "processor_clearing",
    number: "1100",
    name: "Money at the payment processor",
  },
  {
    account_role: "payout_in_transit",
    number: "1110",
    name: "Payouts on their way",
  },
  {
    account_role: "processor_dispute_receivable",
    number: "1120",
    name: "Disputed gifts held by the processor",
  },
  {
    account_role: "promise_receivable",
    number: "1200",
    name: "Promises to give",
  },
  {
    account_role: "due_from_other_funds",
    number: "1300",
    name: "Due from other Funds",
  },
  { account_role: "other_asset", number: "1400", name: "Other assets" },
  {
    account_role: "property_and_equipment",
    number: "1500",
    name: "Property and equipment",
  },
  {
    account_role: "accumulated_depreciation",
    number: "1590",
    name: "Accumulated depreciation",
  },
  { account_role: "payable", number: "2000", name: "Accounts payable" },
  { account_role: "accrued_expense", number: "2100", name: "Accrued expenses" },
  {
    account_role: "organization_card",
    number: "2200",
    name: "Organization cards",
  },
  {
    account_role: "conditional_gift_liability",
    number: "2300",
    name: "Gifts with a condition not yet met",
  },
  {
    account_role: "agent_gift_liability",
    number: "2400",
    name: "Money held for others",
  },
  {
    account_role: "due_to_other_funds",
    number: "2500",
    name: "Due to other Funds",
  },
  {
    account_role: "other_liability",
    number: "2600",
    name: "Other liabilities",
  },
  {
    account_role: "net_assets_without_donor_restrictions",
    number: "3000",
    name: "Net assets without donor restrictions",
  },
  {
    account_role: "net_assets_with_donor_restrictions",
    number: "3100",
    name: "Net assets with donor restrictions",
  },
  {
    account_role: "contribution_income",
    number: "4000",
    name: "Contributions",
  },
  { account_role: "refund", number: "4050", name: "Refunds of contributions" },
  {
    account_role: "dispute",
    number: "4060",
    name: "Contributions lost to disputes",
  },
  {
    account_role: "gift_in_kind_income",
    number: "4100",
    name: "Gifts in kind",
  },
  { account_role: "other_income", number: "4200", name: "Other income" },
  {
    account_role: "release_from_restriction",
    number: "4900",
    name: "Net assets released from restrictions",
  },
  { account_role: "expense", number: "5000", name: "Expenses" },
  {
    account_role: "processor_fee",
    number: "6000",
    name: "Payment processing fees",
  },
  { account_role: "dispute_fee", number: "6010", name: "Dispute fees" },
  {
    account_role: "fund_transfer",
    number: "4950",
    name: "Moved between Funds",
  },
];

export const NATIVE = {
  opening_restriction_evidence: "not_decided",
  processor_fee_fund: "not_decided",
  shared_cash: "by_fund_balance",
  loans_between_funds: "each_authorized",
  donor_preference: "accepted_terms_decide",
  earlier_expense: "not_decided",
  gifts_held_as_agent: "not_decided",
  support_deficits_and_refunds: "not_decided",
  promise_discount_rate: "not_decided",
  wire_fee: "not_decided",
  partial_return: "not_decided",
  control_over_foreign_grants: "not_decided",
  operations_in_usd: "not_decided",
  field_and_partner_advances: "not_decided",
  foreign_items: "held_until_known_in_usd",
  foreign_activity_location: "not_decided",
  cash_definition: "accepted",
  liquidity_order: "not_decided",
  part_year_statements: "not_decided",
  year_end_exception: "none",
  uncorrected_differences_referral: "not_decided",
};

export const NATIVE_POLICY = {
  refunds: "within_contribution_income",
  lost_disputes: "within_contribution_income",
  native_books: { ...NATIVE, operations_in_usd: "confirmed" },
};

export const ANSWERS = {
  outside_books: "none",
  basis: "accrual",
  currency: "usd",
  foreign_items: "none",
  field_offices: "none",
  ...opensIn(OPENING),
  chart: CHART,
};
