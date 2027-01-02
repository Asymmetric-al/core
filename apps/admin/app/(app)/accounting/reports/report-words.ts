import type { ExpenseFunction } from "@asym/api/admin/accounting/expense-answers";
import type {
  AccountingReport,
  ReportAccount,
  ReportFund,
  ReportGaps,
  ReportMonth,
} from "@asym/api/admin/accounting/reports-answer";
import type { Restriction } from "@asym/api/admin/accounting/reports-figures";

import type { ReportName } from "./report-address";

export const REPORT_TITLES: Record<ReportName, string> = {
  "trial-balance": "Trial balance",
  "financial-position": "Financial position",
  activities: "Activities by fund",
};

export const EXPENSE_WORDS: Record<ExpenseFunction, string> = {
  program: "Program",
  management: "Management and general",
  fundraising: "Fundraising",
  shared_cost_pool: "Shared costs not yet divided",
};

export const RESTRICTION_COLUMNS: Record<Restriction, string> = {
  without_donor_restrictions: "Without donor restrictions",
  with_donor_restrictions: "With donor restrictions",
};

export const inSentence = (words: string) =>
  `${words.charAt(0).toLowerCase()}${words.slice(1)}`;

export const accountName = ({ number, name }: ReportAccount) =>
  `${number} ${name}`;

const NAMELESS = "A missionary’s fund";

export function fundNames(funds: readonly ReportFund[]) {
  const nameless = funds.filter(({ name }) => name === null);

  return new Map(
    funds.map((fund) => [
      fund.fundId,
      fund.name ??
        (nameless.length > 1
          ? `${NAMELESS} (${nameless.indexOf(fund) + 1})`
          : NAMELESS),
    ]),
  );
}

export const lineFundName = (name: string | null) => name ?? NAMELESS;

const counted = (count: number, one: string, many: string) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

export const entriesInWords = (count: number) =>
  counted(count, "entry", "entries");

export const linesInWords = (count: number) => counted(count, "line", "lines");

export const leftOutInWords = (count: number) =>
  count === 1
    ? "1 account has nothing to show here, so it isn’t shown."
    : `${counted(count, "account", "accounts")} have nothing to show here, so they aren’t shown.`;

const LISTED = 3;

function inList(names: readonly string[]) {
  const last = names.at(-1) ?? "";

  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${last}`
    : last;
}

function monthsInWords(
  months: readonly ReportMonth[],
  monthName: (start: string) => string,
) {
  const names = months.map(({ periodStart }) => monthName(periodStart));

  return names.length > LISTED
    ? `${names.length} months between ${names[0]} and ${names.at(-1)}`
    : inList(names);
}

export function workingReasons(
  { months, lastMonth }: AccountingReport,
  monthName: (start: string) => string,
) {
  const held = months.filter(({ periodStart }) => periodStart <= lastMonth);

  const reasons = [
    ["Still open", held.filter(({ state }) => state === "open")],
    ["Soft closed only", held.filter(({ state }) => state === "soft_closed")],
    [
      "Changed since the hard close",
      held.filter(
        ({ state, outOfDate }) => state === "hard_closed" && outOfDate,
      ),
    ],
  ] as const;

  return reasons.flatMap(([title, found]) =>
    found.length > 0 ? [`${title}: ${monthsInWords(found, monthName)}.`] : [],
  );
}

function waitingCount(
  count: number | undefined,
  unavailable: string,
  describe: (count: number) => string,
) {
  if (count === undefined) {
    return unavailable;
  }

  return count > 0 ? describe(count) : null;
}

export function gapsInWords(gaps: ReportGaps) {
  const {
    giftsNotReleased,
    giftsChanged,
    termsNotDecided,
    placedGiftsNotDecided,
    giftsWithoutTerms,
    sharedCostMonths,
    feesNotReleased,
    payoutsNotReleased,
  } = gaps;

  return [
    giftsNotReleased > 0
      ? `${counted(giftsNotReleased, "gift isn’t", "gifts aren’t")} released to these books yet.`
      : null,
    giftsChanged > 0
      ? `${counted(giftsChanged, "posted gift was", "posted gifts were")} refunded, disputed, voided or corrected, and these books don’t show all of that yet. Release refunds and disputes under “Refunds and disputes”. Asym can’t record corrections yet, or a dispute that isn’t listed there.`
      : null,
    termsNotDecided > 0
      ? `${counted(termsNotDecided, "set of donor terms isn’t", "sets of donor terms aren’t")} decided yet, so gifts under them wait.`
      : null,
    waitingCount(
      placedGiftsNotDecided,
      "This report doesn’t say how many gifts your team placed are waiting for a decision.",
      (count) =>
        `${counted(count, "gift your team placed isn’t", "gifts your team placed aren’t")} decided yet, so ${count === 1 ? "it waits. Decide it" : "they wait. Decide them"} at the end of “Donor terms”.`,
    ),
    giftsWithoutTerms > 0
      ? `${counted(giftsWithoutTerms, "gift", "gifts")} can’t be decided under “Donor terms”, because ${giftsWithoutTerms === 1 ? "its fund became a missionary’s after it was given. It keeps" : "their funds became a missionary’s after they were given. They keep"} waiting.`
      : null,
    sharedCostMonths > 0
      ? `Shared costs of ${counted(sharedCostMonths, "month", "months")} aren’t divided yet.`
      : null,
    waitingCount(
      feesNotReleased,
      "This report doesn’t say how many processing fees are waiting.",
      (count) =>
        `${counted(count, "processing fee isn’t", "processing fees aren’t")} released to these books yet.`,
    ),
    waitingCount(
      payoutsNotReleased,
      "This report doesn’t say how many payouts are waiting.",
      (count) =>
        `${counted(count, "payout isn’t", "payouts aren’t")} fully released to these books yet.`,
    ),
    gaps.activityLocation === "not_decided"
      ? "Your organization hasn’t decided which place counts for activity abroad, so those costs wait."
      : null,
  ].filter((words) => words !== null);
}

export const CASH_WORDS: Record<
  AccountingReport["cashDefinition"],
  string | null
> = {
  accepted: null,
  not_accepted:
    "Your organization doesn’t accept what Asym counts as cash here: money at the payment processor, undeposited funds and payouts on their way are included.",
  not_decided:
    "Your organization hasn’t decided whether it accepts what Asym counts as cash here: money at the payment processor, undeposited funds and payouts on their way are included.",
};
