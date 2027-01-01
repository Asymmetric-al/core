import { formatMoney } from "@asym/api/money";

import type { OpeningReview } from "@asym/api/field-accounts/opening/answer";

const LOCALE = "en-US";

export const FIRST_POSSIBLE_DAY = "2000-01-01";

export const EARLIER_AMOUNTS =
  "Earlier amounts can’t be brought in yet. That needs private files for your evidence, a way to check them, and protection for the people they name. Asym has to finish these first.";

export const amountOf = (minor: string, currency: string) =>
  formatMoney(Number(minor), currency, LOCALE);

const countFormat = new Intl.NumberFormat(LOCALE);

export const counted = (count: number, one: string, many: string) =>
  `${countFormat.format(count)} ${count === 1 ? one : many}`;

export function dayBefore(day: string) {
  const before = new Date(`${day}T00:00:00Z`);
  before.setUTCDate(before.getUTCDate() - 1);

  return before.toISOString().slice(0, 10);
}

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

export function dayProblem(day: string, today: string) {
  if (!DAY.test(day)) {
    return "Choose a day.";
  }

  if (day > today) {
    return "Choose today or an earlier day.";
  }

  return day < FIRST_POSSIBLE_DAY
    ? "Choose a day from the year 2000 on."
    : undefined;
}

type LeftOut = OpeningReview["leftOut"][number];

export const LEFT_OUT: Record<
  LeftOut["reason"],
  { title: string; one: string; many: string; isGift: boolean }
> = {
  not_linked: {
    title: "Gifts to funds that counted for no field account then",
    one: "gift",
    many: "gifts",
    isGift: true,
  },
  link_stopped: {
    title: "Gifts that finance had stopped counting for a field account",
    one: "gift",
    many: "gifts",
    isGift: true,
  },
  fee_cover: {
    title: "What donors added to cover fees",
    one: "amount",
    many: "amounts",
    isGift: false,
  },
  test_payment: {
    title: "Test payments",
    one: "payment",
    many: "payments",
    isGift: false,
  },
  returned_before_posting: {
    title: "Payments that were returned or voided before they became gifts",
    one: "payment",
    many: "payments",
    isGift: false,
  },
  corrected_record: {
    title: "Reimbursement payments that finance recorded and then corrected",
    one: "record",
    many: "records",
    isGift: false,
  },
};

export const fundOf = ({ fundName }: LeftOut) => fundName ?? "Given to workers";

export const countAndSum = (
  parts: readonly LeftOut[],
  { one, many }: { one: string; many: string },
  currency: string,
) => {
  const facts = parts.reduce((sum, part) => sum + part.facts, 0);
  const minor = parts.reduce((sum, part) => sum + Number(part.amountMinor), 0);

  return `${counted(facts, one, many)}, ${formatMoney(minor, currency, LOCALE)}`;
};
