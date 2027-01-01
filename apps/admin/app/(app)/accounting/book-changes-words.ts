import { BOOKS_REASON_LIMIT } from "@asym/api/admin/accounting/answer";
import type {
  BookChanges,
  FactFamily,
  HeldFacts,
  SetOfBooks,
} from "@asym/api/admin/accounting/book-changes-answer";
import { CONNECTION_REFUSED } from "@asym/api/admin/accounting/connection-answer";

import { isNotAllowed } from "./accounting-api";
import { NOT_ALLOWED } from "./books-words";
import type { ConfirmConnection, PlannedMove } from "./connection-api";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export const MOVE_TITLE = "Move these books to another company";

export const FAMILIES: Record<
  FactFamily,
  { title: string; one: string; many: string }
> = {
  gift: { title: "Gifts", one: "gift", many: "gifts" },
  gift_change: {
    title: "Refunds and other changes",
    one: "refund or other change",
    many: "refunds and other changes",
  },
  processing_fee: {
    title: "Processing fees",
    one: "processing fee",
    many: "processing fees",
  },
  payout: { title: "Payouts", one: "payout", many: "payouts" },
};

export const countedFacts = (family: FactFamily, count: number) =>
  `${count.toLocaleString("en-US")} ${FAMILIES[family][count === 1 ? "one" : "many"]}`;

export const LEFT_OUT: Record<
  BookChanges["leftOut"][number]["reason"],
  string
> = {
  gift_recorded_outside_asym: "gifts recorded outside Asym",
  test_payment: "test payments",
};

export const STATES: Record<SetOfBooks["state"], string> = {
  earlier: "Earlier",
  current: "In use",
  next: "Planned",
};

export const booksName = ({ company }: Pick<SetOfBooks, "company">) =>
  company?.companyName ?? "Books in Asym";

export const plannedIn = (changes: BookChanges | undefined) =>
  changes?.books.find(({ state }) => state === "next");

export const isLate = ({ lateCount }: HeldFacts) => lateCount > 0;

const shifted = (day: string, days: number) => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);

  return date.toISOString().slice(0, 10);
};

export const dayBefore = (day: string) => shifted(day, -1);

export const firstOfNextMonth = (today: string) =>
  `${shifted(`${today.slice(0, 7)}-01`, 31).slice(0, 7)}-01`;

export interface MoveProblem {
  field: keyof PlannedMove;
  message: string;
}

export function moveProblems(
  { firstDay, reason }: PlannedMove,
  { earliestDay, latestDay }: Pick<BookChanges, "earliestDay" | "latestDay">,
) {
  const problems: MoveProblem[] = [];
  const said = reason.trim();

  if (!firstDay || firstDay < earliestDay || firstDay > latestDay) {
    problems.push({
      field: "firstDay",
      message: CONNECTION_REFUSED.first_day_not_offered,
    });
  }

  if (!said) {
    problems.push({
      field: "reason",
      message: CONNECTION_REFUSED.reason_missing,
    });
  } else if ((said.match(/./gsu) ?? []).length > BOOKS_REASON_LIMIT) {
    problems.push({
      field: "reason",
      message: CONNECTION_REFUSED.reason_too_long,
    });
  }

  return problems;
}

export function moveWords(
  error: Error,
  { company, move }: ConfirmConnection,
  planned: SetOfBooks | undefined,
  stillAsked: boolean,
) {
  const title = "The change wasn’t planned";

  if (!isUnknownOutcome(error)) {
    return {
      title,
      description: isNotAllowed(error) ? NOT_ALLOWED : error.message,
    };
  }

  if (!planned) {
    return stillAsked
      ? { title: "The change isn’t confirmed", description: error.message }
      : {
          title,
          description: "The answer was lost, but this page checked again.",
        };
  }

  return planned.company?.companyIdEnding === company.companyIdEnding &&
    planned.firstDay === move?.firstDay &&
    planned.reason === move?.reason
    ? null
    : {
        title: "Another change is planned",
        description:
          "Somebody planned the change below in the meantime. Yours wasn’t used.",
      };
}
