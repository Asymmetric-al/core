import {
  ENTRY_CENTS_LIMIT,
  ENTRY_REFERENCE_LIMIT,
  ENTRY_REFUSED,
} from "@asym/api/admin/accounting/entries-answer";
import type {
  Correction,
  DonorRestriction,
  EntryKind,
  EntryPreview,
  FoundRefusal,
  ListedEntry,
} from "@asym/api/admin/accounting/entries-answer";

import { centsOf } from "./amounts";

export const KIND_WORDS: Record<ListedEntry["entryKind"], string> = {
  ordinary: "Ordinary",
  adjusting: "Adjusting",
  reconciling: "Reconciling",
  release: "Release",
};

export const KIND_OPTIONS: readonly { value: EntryKind; title: string }[] = [
  { value: "ordinary", title: "An ordinary entry" },
  {
    value: "adjusting",
    title: "An adjusting entry, to put a month right before it’s reported",
  },
  {
    value: "reconciling",
    title: "A reconciling entry, for something you found on a statement",
  },
];

export const CORRECTION_WORDS: Record<Correction, string> = {
  reversal: "Reversal",
  adjustment: "Correction",
};

export const RESTRICTION_WORDS: Record<DonorRestriction, string | null> = {
  with_donor_restrictions: "With donor restrictions",
  without_donor_restrictions: "Without donor restrictions",
  not_applicable: null,
};

export const CHANGE_NOTHING =
  "Once posted, an entry never changes. You correct it with another entry.";

export const PRIVACY_NOTE =
  "Don’t write the names of workers, or anything about their care or safety.";

export const GIFTS_NOTE =
  "Never enter a gift here. Gifts are recorded in Contributions.";

export interface DraftLine {
  key: string;
  accountId: string;
  fundId: string;
  donorRestriction: string;
  debit: string;
  credit: string;
}

export const emptyLine = (fundId = ""): DraftLine => ({
  key: crypto.randomUUID(),
  accountId: "",
  fundId,
  donorRestriction: "",
  debit: "",
  credit: "",
});

export function amountsOf({ debit, credit }: DraftLine) {
  const [given, other] = debit.trim() ? [debit, credit] : [credit, debit];
  const cents = other.trim() ? null : centsOf(given);

  if (cents === null || cents === 0 || cents > ENTRY_CENTS_LIMIT) {
    return null;
  }

  return debit.trim()
    ? { debitCents: cents, creditCents: null }
    : { debitCents: null, creditCents: cents };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

export function dayProblem(day: string, today: string) {
  if (!DAY.test(day)) {
    return "Enter the date of the entry.";
  }

  return day > today ? ENTRY_REFUSED.date_in_future : undefined;
}

export const oneLine = (text: string) => text.trim().replaceAll(/\s+/gu, " ");

export const referenceProblem = (reference: string) =>
  (oneLine(reference).match(/./gsu) ?? []).length > ENTRY_REFERENCE_LIMIT
    ? ENTRY_REFUSED.reference_too_long
    : undefined;

export function refusalWords(
  { reason, line, fundId }: FoundRefusal,
  { funds }: Pick<EntryPreview, "funds">,
) {
  const words = ENTRY_REFUSED[reason];

  if (line !== null) {
    return `Line ${line}: ${words}`;
  }

  const fund = funds.find((one) => one.fundId === fundId)?.fundName;

  return fund ? `${fund}: ${words}` : words;
}
