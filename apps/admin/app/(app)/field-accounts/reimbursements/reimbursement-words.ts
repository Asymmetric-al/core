import { formatMoney, parseMoneyToMinorUnits } from "@asym/api/money";

import type {
  HandoffMethod,
  Reimbursement,
} from "@asym/api/field-accounts/reimbursements/answer";

export const money = (minor: number, currency: string) =>
  formatMoney(minor, currency, "en-US");

export const stillOwed = ({ owedMinor, coveredMinor }: Reimbursement) =>
  owedMinor - coveredMinor;

export const oneLine = (text: string) => text.trim().replaceAll(/\s+/gu, " ");

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

export function dayProblem(
  day: string,
  spentOn: readonly string[],
  dayName: (on: string) => string,
) {
  const [first] = [...spentOn].sort();

  return DAY.test(day) && first !== undefined && day < first
    ? `The day can’t be before ${dayName(first)}, when the money was spent. Check the year.`
    : null;
}

export function minorOf(text: string, currency: string) {
  try {
    const minor = parseMoneyToMinorUnits(text, currency);

    return minor > 0 ? minor : null;
  } catch {
    return null;
  }
}

export const HANDOFF_WAYS: Record<HandoffMethod, string> = {
  sent_file: "as a file",
  on_paper: "on paper",
  entered_by_hand: "typed in by hand",
};

export const HANDOFF_CHOICES: readonly {
  value: HandoffMethod;
  title: string;
}[] = [
  { value: "sent_file", title: "I sent the file" },
  { value: "on_paper", title: "I gave it on paper" },
  { value: "entered_by_hand", title: "I typed it in by hand" },
];
