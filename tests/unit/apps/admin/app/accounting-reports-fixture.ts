import type {
  AccountingReport,
  HeldFigure,
  ReportGaps,
  ReportLine,
  ReportLines,
  ReportMonth,
} from "../../../../../packages/api/src/admin/accounting/reports-answer";
import { ENTITY } from "./accounting-chart-fixture";

export const GENERAL = "eeeeeeee-0000-4000-8000-000000000001";

export const WORKER = "eeeeeeee-0000-4000-8000-000000000002";

export const ENTRY = "ffffffff-0000-4000-8000-000000000001";

const WITHOUT = "without_donor_restrictions";

const WITH = "with_donor_restrictions";

const NONE = "not_applicable";

const pad = (value: number) => String(value).padStart(2, "0");

const stateOf = (year: number, month: number): ReportMonth["state"] => {
  if (year === 2026) {
    return "open";
  }

  return month === 12 ? "soft_closed" : "hard_closed";
};

export const MONTHS: ReportMonth[] = Array.from({ length: 16 }, (_, index) => {
  const year = 2025 + Math.floor(index / 12);
  const month = (index % 12) + 1;

  return {
    periodStart: `${year}-${pad(month)}-01`,
    periodEnd: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10),
    fiscalYearStart: `${year}-01-01`,
    state: stateOf(year, month),
    outOfDate: year === 2025 && month === 11,
  };
});

const accountId = (number: string) =>
  `bbbbbbbb-0000-4000-8000-00000000${number}`;

const account = (
  accountRole: AccountingReport["accounts"][number]["accountRole"],
  number: string,
  name: string,
  retired = false,
) => ({ accountId: accountId(number), accountRole, number, name, retired });

const held = (
  number: string,
  fundId: string,
  [before, debits, credits]: readonly [number, number, number],
  donorRestriction: HeldFigure["donorRestriction"] = NONE,
  expenseFunction: HeldFigure["expenseFunction"] = null,
): HeldFigure => ({
  accountId: accountId(number),
  fundId,
  donorRestriction,
  expenseFunction,
  beforeCents: before * 100,
  debitCents: debits * 100,
  creditCents: credits * 100,
});

export const REPORT: AccountingReport = {
  legalEntityId: ENTITY,
  openingDate: "2025-01-01",
  months: MONTHS,
  firstMonth: "2026-01-01",
  lastMonth: "2026-03-01",
  periodRevision: 4,
  mark: { entryId: ENTRY, entries: 9 },
  cashDefinition: "accepted",
  roles: [
    { accountRole: "bank", accountClass: "asset" },
    { accountRole: "processor_clearing", accountClass: "asset" },
    { accountRole: "due_from_other_funds", accountClass: "asset" },
    { accountRole: "accrued_expense", accountClass: "liability" },
    { accountRole: "due_to_other_funds", accountClass: "liability" },
    {
      accountRole: "net_assets_without_donor_restrictions",
      accountClass: "net_assets",
    },
    {
      accountRole: "net_assets_with_donor_restrictions",
      accountClass: "net_assets",
    },
    { accountRole: "contribution_income", accountClass: "revenue" },
    { accountRole: "refund", accountClass: "reduction_of_contributions" },
    {
      accountRole: "release_from_restriction",
      accountClass: "reclassification",
    },
    { accountRole: "expense", accountClass: "expense" },
  ],
  accounts: [
    account("bank", "1000", "Checking"),
    account("processor_clearing", "1200", "Payment processor"),
    account("due_from_other_funds", "1500", "Lent to other funds"),
    account("accrued_expense", "2100", "Accrued expenses"),
    account("due_to_other_funds", "2500", "Borrowed from other funds"),
    account(
      "net_assets_without_donor_restrictions",
      "3000",
      "Opening, without restrictions",
    ),
    account(
      "net_assets_with_donor_restrictions",
      "3100",
      "Opening, with restrictions",
    ),
    account("contribution_income", "4000", "Contributions"),
    account("release_from_restriction", "4800", "Released"),
    account("refund", "4900", "Refunds"),
    account("expense", "5000", "Expenses", true),
    account("expense", "5100", "Travel"),
  ],
  funds: [
    { fundId: GENERAL, name: "General", closed: false },
    { fundId: WORKER, name: null, closed: true },
  ],
  designations: [
    {
      designationId: "dddddddd-0000-4000-8000-000000000001",
      name: "Building",
      amountCents: 150_000,
    },
  ],
  figures: [
    held("1000", GENERAL, [1000, 0, 400]),
    held("1200", GENERAL, [0, 500, 0]),
    held("1500", GENERAL, [0, 200, 0]),
    held("3000", GENERAL, [-800, 0, 0], WITHOUT),
    held("4000", GENERAL, [-300, 0, 500], WITHOUT),
    held("4900", GENERAL, [0, 50, 0], WITHOUT),
    held("5000", GENERAL, [100, 0, 0], WITHOUT, "program"),
    held("5000", GENERAL, [0, 120, 0], WITHOUT, "management"),
    held("5000", GENERAL, [0, 30, 0], WITHOUT, "shared_cost_pool"),
    held("1000", WORKER, [400, 200, 150]),
    held("2500", WORKER, [0, 0, 200]),
    held("3100", WORKER, [-400, 0, 0], WITH),
    held("4800", WORKER, [0, 150, 0], WITH),
    held("4800", WORKER, [0, 0, 150], WITHOUT),
    held("5000", WORKER, [0, 150, 0], WITHOUT, "program"),
  ],
};

export const MOVED: AccountingReport = {
  ...REPORT,
  roles: [
    ...REPORT.roles,
    { accountRole: "fund_transfer", accountClass: "transfer" },
  ],
  accounts: [
    ...REPORT.accounts,
    account("fund_transfer", "4950", "Moved between Funds"),
  ],
  figures: [
    ...REPORT.figures,
    held("1000", GENERAL, [0, 0, 80]),
    held("4950", GENERAL, [0, 80, 0], WITHOUT),
    held("1000", WORKER, [0, 80, 0]),
    held("4950", WORKER, [0, 0, 80], WITHOUT),
  ],
};

export const GAPS: ReportGaps = {
  legalEntityId: ENTITY,
  entries: 9,
  openingRecorded: true,
  giftsNotReleased: 3,
  giftsChanged: 1,
  termsNotDecided: 2,
  placedGiftsNotDecided: 4,
  giftsWithoutTerms: 1,
  sharedCostMonths: 1,
  feesNotReleased: 2,
  payoutsNotReleased: 3,
  activityLocation: "not_decided",
};

const LINE: ReportLine = {
  entryId: ENTRY,
  ordinal: 1,
  entryDate: "2026-02-10",
  entryKind: "ordinary",
  origin: "source_fact",
  correction: null,
  accountId: accountId("4900"),
  accountNumber: "4900",
  accountName: "Refunds",
  fundId: GENERAL,
  fundName: "General",
  donorRestriction: WITHOUT,
  expenseFunction: null,
  debitCents: 3000,
  creditCents: null,
};

export const REFUND_LINES: ReportLines = {
  legalEntityId: ENTITY,
  periodRevision: 4,
  newer: 0,
  count: 2,
  debitCents: 5000,
  creditCents: 0,
  lines: [LINE],
  more: true,
};

export const REFUND_LINES_REST: ReportLines = {
  ...REFUND_LINES,
  lines: [
    {
      ...LINE,
      ordinal: 2,
      entryDate: "2026-01-20",
      debitCents: 2000,
      fundId: WORKER,
      fundName: null,
      correction: "adjustment",
    },
  ],
  more: false,
};
