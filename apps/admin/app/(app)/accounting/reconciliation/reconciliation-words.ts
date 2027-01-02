import {
  RECONCILIATION_PAGE,
  RECONCILIATION_REFUSED,
} from "@asym/api/admin/accounting/reconciliation-answer";
import type {
  BookSide,
  OpeningItem,
  Reconciliation,
  ReconciliationFigures,
} from "@asym/api/admin/accounting/reconciliation-answer";

import { inDollars } from "../amounts";
import { counted } from "../bank-words";

import type { ReconciliationAsked } from "./reconciliation-api";
import type { View } from "./reconciliation-address";
import type { ChangeTitles } from "../use-change";

export const TITLE = "Bank reconciliation";

export const VIEW_TITLES: Record<View, string> = {
  match: "Match",
  matches: "What’s matched",
  finish: "Finish",
};

export const NOT_BANK_MATCH =
  "This isn’t Bank Match: here you compare your books with the bank, and nothing you do changes a gift.";

export const CHANGE_TITLES: Record<ReconciliationAsked["kind"], ChangeTitles> =
  {
    link: {
      refused: "The account wasn’t saved",
      lost: "The account isn’t confirmed",
      saved: "The account was saved",
    },
    statement: {
      refused: "The statement wasn’t saved",
      lost: "The statement isn’t confirmed",
      saved: "The statement was saved",
    },
    match: {
      refused: "Nothing was matched",
      lost: "The match isn’t confirmed",
      saved: "Matched",
    },
    undo: {
      refused: "The match wasn’t taken apart",
      lost: "Your change isn’t confirmed",
      saved: "The match was taken apart",
    },
    undoAll: {
      refused: "The matches weren’t taken apart",
      lost: "Your change isn’t confirmed",
      saved: "The matches were taken apart",
    },
    finish: {
      refused: "It wasn’t finished",
      lost: "Finishing isn’t confirmed",
      saved: "The reconciliation is finished",
    },
    reopen: {
      refused: "It wasn’t reopened",
      lost: "Reopening isn’t confirmed",
      saved: "The reconciliation is open again",
    },
  };

export const LINK_OVERTAKEN =
  "Somebody else changed this account while you had it open, so nothing was saved.";

export const overtakenSince = (kind: ReconciliationAsked["kind"]) =>
  `This ${kind === "link" ? "account" : "reconciliation"} has changed since your first try. Check what it says now.`;

const NAMELESS = "A missionary’s fund";

export const fundName = (name: string | null) => name ?? NAMELESS;

export function fundRows(funds: ReconciliationFigures["funds"]) {
  const nameless = funds.filter((fund) => fund.fundName === null);

  return funds.map((fund) => ({
    ...fund,
    name:
      fund.fundName ??
      (nameless.length > 1
        ? `${NAMELESS} (${nameless.indexOf(fund) + 1})`
        : NAMELESS),
  }));
}

export const moneyWords = (cents: number) =>
  `${cents < 0 ? "Money out" : "Money in"} ${inDollars(Math.abs(cents))}`;

export const bookKey = ({
  entryId,
  ordinal,
  openItemId,
}: Pick<BookSide, "entryId" | "ordinal" | "openItemId">) =>
  openItemId ?? `${entryId}:${ordinal}`;

export function bookInput({
  entryId,
  ordinal,
  openItemId,
}: Pick<BookSide, "entryId" | "ordinal" | "openItemId">) {
  if (openItemId !== null) {
    return { openItemId };
  }

  return entryId === null || ordinal === null ? null : { entryId, ordinal };
}

export const offWords = (offCents: number, what: string) =>
  offCents === 0
    ? "This adds up."
    : `Off by ${inDollars(Math.abs(offCents))}: ${what} ${offCents > 0 ? "more" : "less"} than the statement.`;

export const AT_BANK = "Already at the bank, missing in your books";

export function openWords(
  { amountCents, openItemId }: Pick<BookSide, "amountCents" | "openItemId">,
  items: readonly OpeningItem[],
  { hasOpening }: Pick<ReconciliationFigures, "hasOpening">,
) {
  if (openItemId !== null) {
    const side = items.find(
      (item) => item.openItemId === openItemId,
    )?.missingFrom;

    if (side === "books") {
      return AT_BANK;
    }

    if (!hasOpening && side !== "bank") {
      return "From before your books began";
    }
  }

  return amountCents < 0 ? "Payment not cashed yet" : "Deposit on the way";
}

export const pageWords = (offset: number, shown: number, total: number) =>
  total <= RECONCILIATION_PAGE
    ? null
    : `${(offset + 1).toLocaleString("en-US")} to ${(offset + shown).toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`;

export const STATE_WORDS: Record<Reconciliation["state"], string> = {
  working: "In progress",
  finished: "Finished",
  dropped: "Given up",
};

const stateOf = ({ state }: Reconciliation) => STATE_WORDS[state].toLowerCase();

export function changesBetween(
  before: Reconciliation,
  now: Reconciliation,
  dayName: (day: string) => string,
) {
  const [then, today] = [before.figures, now.figures];

  const facts: [string, string, string][] = [
    ["The reconciliation", stateOf(before), stateOf(now)],
    ["The end date", dayName(then.endDate), dayName(today.endDate)],
    [
      "The closing balance",
      inDollars(then.closingCents),
      inDollars(today.closingCents),
    ],
    [
      "The balance before",
      inDollars(then.beforeCents),
      inDollars(today.beforeCents),
    ],
    ["Open bank rows", counted(then.rowsOpen), counted(today.rowsOpen)],
    [
      "Open lines of the books",
      counted(then.linesOpen, "line"),
      counted(today.linesOpen, "line"),
    ],
    [
      "Matched lines of the books",
      inDollars(then.clearedCents),
      inDollars(today.clearedCents),
    ],
  ];

  return facts.flatMap(([what, was, is]) =>
    was === is ? [] : [`${what}: was ${was}, now ${is}.`],
  );
}

export const finishProblems = ({ figures }: Reconciliation) =>
  figures.refusals.flatMap((reason) =>
    reason === "earlier_not_finished" &&
    figures.refusals.includes("earlier_changed")
      ? []
      : [RECONCILIATION_REFUSED[reason]],
  );

export const twoPeopleAbove = (cents: number) =>
  `Your organization asks for two people above ${inDollars(cents)}. Asym can’t ask a second person for a reconciliation yet. So nobody can finish a statement here whose closing balance, money in or money out is more than that.`;
