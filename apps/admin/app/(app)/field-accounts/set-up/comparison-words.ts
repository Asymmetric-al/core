import { money as formatted } from "../reimbursements/reimbursement-words";

import type { OpeningShadowAnswer } from "@asym/api/field-accounts/opening-shadow/answer";

export type Shadow = NonNullable<OpeningShadowAnswer["shadow"]>;

export type Result = NonNullable<Shadow["result"]>;

export type Account = Result["accounts"][number];

export type LeftOut = Result["leftOut"][number];

export const countOf = (count: number, one: string, more: string) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : more}`;

export const linesOf = (lines: number) => countOf(lines, "line", "lines");

export const money = (minor: string | bigint, currency: string) =>
  formatted(Number(minor), currency);

const NO_LONGER_FITS =
  "The prepared opening no longer fits. Review it under Your setup.";

const CHANGES = new Map([
  ["manifest_not_current", "The prepared opening was replaced or discarded."],
  [
    "links_changed",
    "A fund or worker counts for a field account differently now.",
  ],
  ["rules_changed", "Asym’s own counting rules were updated."],
  [
    "environment_changed",
    "The comparison comes from another environment, such as practice data.",
  ],
  ["shadow_not_current", "A newer comparison was started."],
]);

export const changesInWords = (changes: string[]) => [
  ...new Set(changes.map((change) => CHANGES.get(change) ?? NO_LONGER_FITS)),
];

const DIFFERENCES = new Map([
  [
    "account_differs",
    "Some field accounts have another total than Giving, for no known reason.",
  ],
  [
    "lines_differ",
    "Some gift lines have another place or amount than Giving gives them.",
  ],
  [
    "totals_differ",
    "What is counted, left out and not placed doesn’t add up to all gifts.",
  ],
  [
    "coverage_differs",
    "The gifts before and since the first day aren’t all the gifts that Giving has.",
  ],
]);

export const differenceInWords = (cause: string, gifts: Result["gifts"]) =>
  cause === "gift_failed"
    ? `${countOf(gifts.failed, "gift", "gifts")} couldn’t be placed.`
    : (DIFFERENCES.get(cause) ?? `Another check failed (code ${cause}).`);

const FAILURES = new Map([
  ["incomplete_fund_correction", "A change of fund was recorded only in part."],
  ["missing_giving_line", "Giving lacks a line of this gift."],
  [
    "inconsistent_field_account_line",
    "A line of this gift comes to another amount than Giving has.",
  ],
  ["no_designated_lines", "This gift names no fund and no worker."],
  [
    "assessment_policy_missing",
    "Asym lacks the administrative assessment setting of this legal entity. Contact support.",
  ],
  [
    "assessment_policy_unsupported",
    "Asym can’t work out the administrative assessment of this legal entity yet. Contact support.",
  ],
]);

export const failureInWords = (code: string) =>
  FAILURES.get(code) ?? `Asym couldn’t work through this gift (code ${code}).`;

export function accountsInWords({
  accountCount,
  accountsDiffering,
}: Pick<Result, "accountCount" | "accountsDiffering">) {
  const all = `${countOf(accountCount, "field account", "field accounts")}.`;

  if (accountCount === 1) {
    return `${all} It ${accountsDiffering === 0 ? "agrees with" : "differs from"} Giving.`;
  }

  return accountsDiffering === 0
    ? `${all} All agree with Giving.`
    : `${all} ${countOf(accountsDiffering, "differs from Giving and comes first.", "differ from Giving and come first.")}`;
}

export function besideGiving(
  { countedMinor, givingMinor, notPlacedMinor }: Account,
  currency: string,
) {
  const giving = `Giving has ${money(givingMinor, currency)}`;
  const notPlaced = BigInt(notPlacedMinor);
  const rest = BigInt(givingMinor) - notPlaced - BigInt(countedMinor);

  const unexplained =
    rest > 0n
      ? `${money(rest, currency)} is missing here.`
      : `${money(-rest, currency)} is too much here.`;

  if (notPlaced === 0n) {
    return rest === 0n ? "Same as Giving." : `${giving}, so ${unexplained}`;
  }

  const inGifts = `${money(notPlaced, currency)} is in gifts that couldn’t be placed.`;

  return rest === 0n
    ? `${giving}. The missing ${inGifts}`
    : `${giving}. ${inGifts} Without them, ${unexplained}`;
}

export function totalsInWords(
  { giftsMinor, countedMinor, leftOutMinor, failedMinor }: Result["control"],
  currency: string,
) {
  const rest =
    BigInt(giftsMinor) -
    BigInt(countedMinor) -
    BigInt(leftOutMinor) -
    BigInt(failedMinor);

  if (rest === 0n) {
    return "The last three add up to all gifts.";
  }

  return rest > 0n
    ? `${money(rest, currency)} of all gifts is in none of the three.`
    : `The last three come to ${money(-rest, currency)} more than all gifts.`;
}

export const REASONS: Record<LeftOut["reason"], string> = {
  worker_not_linked: "For workers without a field account",
  link_stopped: "Linked before, but no longer when the gift came",
  no_account_in_currency:
    "Linked, but without a field account in this currency",
  not_linked: "For funds that aren’t linked to a field account",
  fee_cover: "Fees that donors covered",
  test_payment: "Test payments",
};

export const REASON_ORDER = [
  "worker_not_linked",
  "link_stopped",
  "no_account_in_currency",
  "not_linked",
  "fee_cover",
  "test_payment",
] as const satisfies readonly LeftOut["reason"][];

export const lateInWords = (
  { gifts, amountMinor }: Result["late"],
  currency: string,
) => {
  const one = gifts === 1;

  return `${countOf(gifts, "gift from before the first day was", "gifts from before the first day were")} entered or changed later, by ${money(amountMinor, currency)} in all. ${one ? "It isn’t" : "They aren’t"} in this comparison, and Asym won’t count ${one ? "it by itself" : "them by itself"}.`;
};
