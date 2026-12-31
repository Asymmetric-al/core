"use client";

import { MATCH_MEMBERS_LIMIT } from "@asym/api/admin/accounting/reconciliation-answer";
import type {
  BankSide,
  BookSide,
  Reconciliation,
  ReconciliationList,
} from "@asym/api/admin/accounting/reconciliation-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { RefObject } from "react";

import { inDollars } from "../amounts";
import { counted } from "../bank-words";
import { focusSoon } from "../books-form";
import { useDayName } from "../moment";
import { RECONCILIATION_QUERY_KEY, loadList } from "./reconciliation-api";
import { bookKey, moneyWords } from "./reconciliation-words";
import { bankItems, bookItems } from "./side-items";

export interface Choice {
  bank: ReadonlyMap<string, BankSide>;
  books: ReadonlyMap<string, BookSide>;
  revision: number;
}

type Side = "bank" | "books";

type Left = "matched" | "gone";

export const noChoice = (revision: number): Choice => ({
  bank: new Map(),
  books: new Map(),
  revision,
});

const without = <Item,>(
  side: ReadonlyMap<string, Item>,
  isLeft: (key: string) => boolean,
) => new Map([...side].filter(([key]) => !isLeft(key)));

export function toggled<Item>(
  side: ReadonlyMap<string, Item>,
  key: string,
  item: Item,
  checked: boolean,
) {
  const next = new Map(side);

  if (checked) {
    next.set(key, item);
  } else {
    next.delete(key);
  }

  return next;
}

async function readAll(
  read: (offset: number) => Promise<ReconciliationList>,
  offset = 0,
): Promise<ReconciliationList[]> {
  const page = await read(offset);
  const next = offset + page.items.length;

  return page.items.length === 0 || next >= page.total
    ? [page]
    : [page, ...(await readAll(read, next))];
}

const standingIn = (page: ReconciliationList) => [
  ...bankItems(page).map((row) => ({
    key: row.observationId,
    isGone: !row.counts,
    isMatched: row.matchId !== null,
  })),
  ...bookItems(page).map((line) => ({
    key: bookKey(line),
    isGone: false,
    isMatched: line.matchId !== null || line.isMatchedLater,
  })),
];

interface Wanted {
  list: Side;
  key: string;
  day: string;
  cents: number;
}

const wantedOf = ({ bank, books }: Choice): Wanted[] => {
  const sides = [
    { list: "bank" as const, items: [...bank] },
    { list: "books" as const, items: [...books] },
  ];

  return sides.flatMap(({ list, items }) =>
    items.map(([key, { date, amountCents }]) => ({
      list,
      key,
      day: date,
      cents: Math.abs(amountCents),
    })),
  );
};

async function leftOnDay(
  reconciliationId: string,
  wanted: readonly [Wanted, ...Wanted[]],
  signal: AbortSignal,
) {
  const [{ list, day, cents }] = wanted;

  const filters = {
    onlyOpen: false,
    amountCents: wanted.every((one) => one.cents === cents) ? cents : null,
    from: day,
    to: day,
  };

  const pages = await readAll((offset) =>
    loadList(reconciliationId, list, filters, offset, signal),
  );

  const found = new Map(
    pages.flatMap(standingIn).map((item) => [item.key, item] as const),
  );

  return wanted.flatMap(({ key }): [string, Left][] => {
    const item = found.get(key);

    if (!item || item.isGone) {
      return [[key, "gone"]];
    }

    return item.isMatched ? [[key, "matched"]] : [];
  });
}

async function leftOf(
  reconciliationId: string,
  wanted: readonly Wanted[],
  signal: AbortSignal,
) {
  const days = new Map<string, [Wanted, ...Wanted[]]>();

  for (const one of wanted) {
    const place = `${one.list} ${one.day}`;
    days.set(place, [one, ...(days.get(place) ?? [])]);
  }

  const left = await Promise.all(
    [...days.values()].map((onDay) =>
      leftOnDay(reconciliationId, onDay, signal),
    ),
  );

  return Object.fromEntries(left.flat());
}

export function useStillThere(shown: Reconciliation, picked: Choice) {
  const { reconciliationId, revision } = shown;
  const wanted = wantedOf(picked);

  const {
    data = {},
    isPlaceholderData,
    isPending,
  } = useQuery<Record<string, Left>>({
    queryKey: [
      ...RECONCILIATION_QUERY_KEY,
      "chosen",
      reconciliationId,
      revision,
      wanted,
    ],
    queryFn: ({ signal }) => leftOf(reconciliationId, wanted, signal),
    enabled: wanted.length > 0,
    initialData: picked.revision === revision ? {} : undefined,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    retry: false,
  });

  const isLeft = (key: string) => data[key] !== undefined;
  const left = wanted.flatMap(({ key }) => data[key] ?? []);

  const chosen: Choice = {
    bank: without(picked.bank, isLeft),
    books: without(picked.books, isLeft),
    revision: isPlaceholderData || isPending ? picked.revision : revision,
  };

  return { chosen, left };
}

const LEFT_WORDS: Record<Left, [string, string]> = {
  matched: ["is matched already.", "are matched already."],
  gone: [
    "isn’t in this reconciliation any more.",
    "aren’t in this reconciliation any more.",
  ],
};

export function ChoiceChanged({ left }: { left: readonly Left[] }) {
  if (left.length === 0) {
    return null;
  }

  return (
    <Alert variant="warning" role="status">
      <Users aria-hidden="true" />
      <AlertTitle>Your choice changed</AlertTitle>
      <AlertDescription>
        {(["matched", "gone"] as const).map((why) => {
          const count = left.filter((one) => one === why).length;
          const [singular, plural] = LEFT_WORDS[why];

          return count === 0 ? null : (
            <p key={why}>
              {`${count.toLocaleString("en-US")} of what you chose ${count === 1 ? singular : plural}`}
            </p>
          );
        })}
        <p>The rest of your choice stays.</p>
      </AlertDescription>
    </Alert>
  );
}

const sumOf = (side: ReadonlyMap<string, { amountCents: number }>) =>
  [...side.values()].reduce((sum, { amountCents }) => sum + amountCents, 0);

function ChosenSide({
  title,
  items,
  onRemove,
}: {
  title: string;
  items: readonly {
    key: string;
    date: string;
    amountCents: number;
    text: string | null;
  }[];
  onRemove: (key: string) => void;
}) {
  const titleId = useId();
  const dayName = useDayName();

  if (items.length === 0) {
    return null;
  }

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p id={titleId} className="font-medium">
        {title}
      </p>
      <ul
        aria-labelledby={titleId}
        className="flex flex-col divide-y divide-border"
      >
        {items.map(({ key, date, amountCents, text }) => (
          <li
            key={key}
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5"
          >
            <span className="min-w-0 wrap-anywhere tabular-nums">
              {[`${dayName(date)}: ${moneyWords(amountCents)}`, text]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Remove: ${dayName(date)}, ${moneyWords(amountCents)}`}
              onClick={() => onRemove(key)}
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ChosenBar({
  chosen,
  pending,
  heading,
  onMatch,
  onChange,
}: {
  chosen: Choice;
  pending: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  onMatch: () => void;
  onChange: (chosen: Choice) => void;
}) {
  const wordsId = useId();
  const listId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const bank = sumOf(chosen.bank);
  const books = sumOf(chosen.books);
  const members = chosen.bank.size + chosen.books.size;

  if (members === 0) {
    return null;
  }

  const tooMany =
    chosen.bank.size > MATCH_MEMBERS_LIMIT ||
    chosen.books.size > MATCH_MEMBERS_LIMIT;

  const equalWords = tooMany
    ? `One match holds at most ${MATCH_MEMBERS_LIMIT.toLocaleString("en-US")} rows and as many lines.`
    : "Both sides are equal.";

  const remove = (side: Side, key: string) => {
    onChange({
      ...chosen,
      [side]: without<BankSide | BookSide>(chosen[side], (one) => one === key),
    });
    focusSoon(members === 1 ? heading : toggle);
  };

  return (
    <div
      role="group"
      aria-label="What you chose"
      className="z-10 flex flex-col gap-3 rounded-lg border border-border bg-background p-3 text-sm sm:sticky sm:bottom-0"
    >
      {open ? (
        <div
          id={listId}
          className="grid gap-4 sm:max-h-48 sm:overflow-y-auto lg:grid-cols-2"
        >
          <ChosenSide
            title="From the bank"
            items={[...chosen.bank].map(([key, row]) => ({
              key,
              date: row.date,
              amountCents: row.amountCents,
              text: row.description,
            }))}
            onRemove={(key) => remove("bank", key)}
          />
          <ChosenSide
            title="From your books"
            items={[...chosen.books].map(([key, line]) => ({
              key,
              date: line.date,
              amountCents: line.amountCents,
              text: line.reason ?? line.reference,
            }))}
            onRemove={(key) => remove("books", key)}
          />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          id={wordsId}
          role="status"
          className="flex min-w-0 flex-col gap-0.5"
        >
          <p className="tabular-nums">
            {`Bank: ${counted(chosen.bank.size)}, ${inDollars(bank)}. Books: ${counted(chosen.books.size, "line")}, ${inDollars(books)}.`}
          </p>
          <p className="font-medium tabular-nums">
            {bank === books
              ? equalWords
              : `The two sides differ by ${inDollars(Math.abs(bank - books))}.`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={pending || tooMany || bank !== books}
            focusableWhenDisabled
            aria-describedby={wordsId}
            onClick={onMatch}
          >
            {pending ? "Matching…" : "Match these"}
          </Button>
          <Button
            ref={toggle}
            variant="outline"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            onClick={() => setOpen(!open)}
          >
            {open ? "Hide what you chose" : "Show what you chose"}
          </Button>
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => {
              onChange(noChoice(chosen.revision));
              heading.current?.focus();
            }}
          >
            Clear
          </Button>
        </div>
      </div>
    </div>
  );
}
