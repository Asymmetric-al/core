"use client";

import {
  OPENING_ITEMS_LIMIT,
  RECONCILIATION_REFUSED,
} from "@asym/api/admin/accounting/reconciliation-answer";
import type {
  MissingFrom,
  OpeningItem,
  OpeningItemInput,
} from "@asym/api/admin/accounting/reconciliation-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useRef, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";
import { z } from "zod";

import { centsOf, inDollars, plainAmount, signedCentsOf } from "../amounts";
import { useProblems } from "../bank-forms";
import { TickBox, focusSoon } from "../books-form";
import { ChoiceField } from "../choice-field";
import { oneLine, referenceProblem } from "../entries-words";
import { useDayName } from "../moment";
import { TextField } from "../text-field";

import { AT_BANK } from "./reconciliation-words";

import type { ReconciliationAsked } from "./reconciliation-api";
import type { Sending } from "../use-change";

type Statement = Extract<ReconciliationAsked, { kind: "statement" }>["body"];

interface DraftItem {
  key: string;
  openItemId: string | null;
  date: string;
  reference: string;
  amount: string;
  kind: "payment" | "deposit";
  missingFrom: MissingFrom;
}

export interface Opening {
  fromNothing: boolean;
  openingDate: string;
  bookCents: number;
  items: readonly OpeningItem[];
}

const ITEM_KINDS = [
  { value: "payment", label: "A payment not cashed yet" },
  { value: "deposit", label: "A deposit on the way" },
];

const AT_BANK_KINDS = [
  { value: "payment", label: "Money the bank had received" },
  { value: "deposit", label: "Money the bank had paid out" },
];

const PLACES = [
  {
    value: "bank",
    label: "Not at the bank yet: a check or a deposit on its way",
  },
  { value: "books", label: AT_BANK },
];

const placeOf = (value: string): MissingFrom =>
  value === "bank" || value === "books" ? value : null;

const isDay = (text: string) => z.iso.date().safeParse(text).success;

const balanceText = (cents: number | null) =>
  cents === null
    ? ""
    : `${cents < 0 ? "-" : ""}${plainAmount(Math.abs(cents))}`;

const draftOf = (item?: OpeningItem): DraftItem => ({
  key: item?.openItemId ?? crypto.randomUUID(),
  openItemId: item?.openItemId ?? null,
  date: item?.date ?? "",
  reference: item?.reference ?? "",
  amount: item ? plainAmount(Math.abs(item.amountCents)) : "",
  kind: item && item.amountCents > 0 ? "deposit" : "payment",
  missingFrom: item?.missingFrom ?? null,
});

function itemOf(draft: DraftItem): OpeningItemInput | null {
  const cents = centsOf(draft.amount);
  const reference = oneLine(draft.reference);

  return isDay(draft.date) && reference && cents !== null && cents > 0
    ? {
        openItemId: draft.openItemId,
        date: draft.date,
        reference,
        amountCents: draft.kind === "payment" ? -cents : cents,
        missingFrom: draft.missingFrom,
      }
    : null;
}

const amountMissing = ({ amount }: DraftItem) => (centsOf(amount) ?? 0) === 0;

const itemIds = (id: string, { key }: DraftItem) => ({
  place: `${id}-${key}-place`,
  date: `${id}-${key}-date`,
  reference: `${id}-${key}-reference`,
  kind: `${id}-${key}-kind`,
  amount: `${id}-${key}-amount`,
});

function itemProblems(
  id: string,
  draft: DraftItem,
  place: number,
  { fromNothing, openingDate }: Opening,
) {
  const ids = itemIds(id, draft);

  const needs = (wrong: boolean, message: string) =>
    wrong ? `Item ${place}: ${message}` : undefined;

  const tooLong = referenceProblem(draft.reference);

  return [
    {
      id: ids.place,
      message: needs(
        fromNothing && draft.missingFrom === null,
        "Say whether it was already at the bank.",
      ),
    },
    {
      id: ids.date,
      message:
        needs(!isDay(draft.date), "Enter its date.") ??
        needs(
          draft.date >= openingDate,
          RECONCILIATION_REFUSED.open_item_too_late,
        ),
    },
    {
      id: ids.reference,
      message:
        needs(!oneLine(draft.reference), "Enter its reference.") ??
        (tooLong ? needs(true, tooLong) : undefined),
    },
    {
      id: ids.amount,
      message: needs(amountMissing(draft), "Enter its amount."),
    },
  ];
}

function ItemFields({
  id,
  fromNothing,
  draft,
  place,
  isNew,
  problemOf,
  onChange,
  onRemove,
}: {
  id: string;
  fromNothing: boolean;
  draft: DraftItem;
  place: number;
  isNew: boolean;
  problemOf: (id: string) => string | undefined;
  onChange: (draft: DraftItem) => void;
  onRemove: () => void;
}) {
  const ids = itemIds(id, draft);
  const titleId = `${id}-${draft.key}`;

  return (
    <li className="flex flex-col gap-3 py-4">
      <div className="flex min-h-8 items-center justify-between gap-4">
        <h5 id={titleId} className="text-sm font-medium">
          Item {place}
        </h5>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Remove item ${place}`}
          onClick={onRemove}
        >
          Remove
        </Button>
      </div>
      <div
        role="group"
        aria-labelledby={titleId}
        className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        {fromNothing ? (
          <div className="sm:col-span-2 lg:col-span-4">
            <ChoiceField
              id={ids.place}
              label="Where was it when your books began?"
              placeholder="Choose one"
              choices={PLACES}
              value={draft.missingFrom ?? ""}
              onChange={(value) =>
                onChange({ ...draft, missingFrom: placeOf(value) })
              }
              problem={problemOf(ids.place)}
              autoFocus={isNew}
            />
          </div>
        ) : null}
        <ChoiceField
          id={ids.kind}
          label="What is it?"
          choices={draft.missingFrom === "books" ? AT_BANK_KINDS : ITEM_KINDS}
          value={draft.kind}
          onChange={(kind) =>
            onChange({
              ...draft,
              kind: kind === "deposit" ? "deposit" : "payment",
            })
          }
          autoFocus={isNew && !fromNothing}
          required
        />
        <TextField
          id={ids.date}
          label="Date"
          type="date"
          value={draft.date}
          onChange={(date) => onChange({ ...draft, date })}
          problem={problemOf(ids.date)}
          required
        />
        <TextField
          id={ids.reference}
          label="Reference"
          value={draft.reference}
          onChange={(reference) => onChange({ ...draft, reference })}
          problem={problemOf(ids.reference)}
          required
        />
        <TextField
          id={ids.amount}
          label="Amount"
          inputMode="decimal"
          value={draft.amount}
          onChange={(amount) => onChange({ ...draft, amount })}
          problem={problemOf(ids.amount)}
          required
        />
      </div>
    </li>
  );
}

function OpeningFields({
  id,
  opening,
  balance,
  items,
  problemOf,
  onBalance,
  onItems,
}: {
  id: string;
  opening: Opening;
  balance: string;
  items: readonly DraftItem[];
  problemOf: (id: string) => string | undefined;
  onBalance: (balance: string) => void;
  onItems: (items: DraftItem[]) => void;
}) {
  const dayName = useDayName();
  const listId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const [added, setAdded] = useState<string | null>(null);
  const cents = signedCentsOf(balance);

  const listed = items.reduce(
    (sum, draft) => sum + (itemOf(draft)?.amountCents ?? 0),
    0,
  );

  return (
    <section aria-labelledby={listId} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h4 id={listId} className="text-sm font-medium">
          When your books began
        </h4>
        <p className="text-sm text-muted-foreground">
          {opening.fromNothing
            ? `Your books began on ${dayName(opening.openingDate)} with nothing in this account. List here what the bank’s balance from before is made of. A check or a deposit on its way waits until the bank shows it. What was already at the bank you enter in your books, and then you match the two.`
            : `Your books began on ${dayName(opening.openingDate)} with ${inDollars(opening.bookCents)} in this account. The bank may have said another amount, because of payments not cashed yet and deposits still on the way. List each one here. You match it when the bank shows it.`}
        </p>
      </div>
      <div className="w-full sm:w-72">
        <TextField
          id={`${id}-opening`}
          label="The bank’s balance at the end of the day before"
          description="Put a minus in front if the account was overdrawn."
          inputMode="text"
          value={balance}
          onChange={onBalance}
          problem={problemOf(`${id}-opening`)}
          required
        />
      </div>
      {items.length > 0 ? (
        <ul
          aria-label="Items still open when your books began"
          className="flex flex-col divide-y divide-border"
        >
          {items.map((draft, index) => (
            <ItemFields
              key={draft.key}
              id={id}
              fromNothing={opening.fromNothing}
              draft={draft}
              place={index + 1}
              isNew={draft.key === added}
              problemOf={problemOf}
              onChange={(next) =>
                onItems(items.map((one) => (one.key === next.key ? next : one)))
              }
              onRemove={() => {
                onItems(items.filter(({ key }) => key !== draft.key));
                focusSoon(addButton);
              }}
            />
          ))}
        </ul>
      ) : null}
      {items.length < OPENING_ITEMS_LIMIT ? (
        <Button
          ref={addButton}
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => {
            const draft = draftOf();
            setAdded(draft.key);
            onItems([...items, draft]);
          }}
        >
          Add an open item
        </Button>
      ) : null}
      {cents === null ? null : (
        <p role="status" className="text-sm tabular-nums">
          {cents + listed === opening.bookCents
            ? `${inDollars(cents)} and the items make ${inDollars(opening.bookCents)}, as your books say.`
            : `${inDollars(cents)} and the items make ${inDollars(cents + listed)}. Your books say ${inDollars(opening.bookCents)}, so ${inDollars(Math.abs(cents + listed - opening.bookCents))} isn’t explained yet.`}
        </p>
      )}
    </section>
  );
}

export function StatementForm({
  legalEntityId,
  bankAccountId,
  today,
  after,
  opening: before,
  existing,
  closedWords = null,
  sending,
  onCancel,
  children,
}: {
  legalEntityId: string;
  bankAccountId: string;
  today: string;
  after: string | null;
  opening: Opening | null;
  existing: {
    reconciliationId: string;
    revision: number;
    endDate: string;
    closingCents: number;
    beforeCents: number;
  } | null;
  closedWords?: string | null;
  sending: Sending<ReconciliationAsked>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const dayName = useDayName();
  const [endDate, setEndDate] = useState(existing?.endDate ?? "");

  const [closing, setClosing] = useState(
    balanceText(existing?.closingCents ?? null),
  );

  const [balance, setBalance] = useState(
    balanceText(existing?.beforeCents ?? null),
  );

  const [items, setItems] = useState(
    () => before?.items.map((item) => draftOf(item)) ?? [],
  );

  const [hadBalance, setHadBalance] = useState(
    Boolean(existing?.beforeCents) || items.length > 0,
  );

  const opening = before?.fromNothing && !hadBalance ? null : before;
  const closingCents = signedCentsOf(closing);
  const openingCents = opening ? signedCentsOf(balance) : null;

  const dateProblem = () => {
    if (!isDay(endDate)) {
      return "Enter the last day of the statement.";
    }

    return endDate > today
      ? RECONCILIATION_REFUSED.end_date_in_future
      : undefined;
  };

  const problems = useProblems([
    { id: `${id}-end`, message: dateProblem() },
    {
      id: `${id}-closing`,
      message:
        closingCents === null
          ? "Enter the closing balance as the statement gives it."
          : undefined,
    },
    ...(opening
      ? [
          {
            id: `${id}-opening`,
            message:
              openingCents === null
                ? "Enter the bank’s balance when your books began."
                : undefined,
          },
          ...items.flatMap((draft, index) =>
            itemProblems(id, draft, index + 1, opening),
          ),
        ]
      : []),
  ]);

  const missing = problems.list("This can’t be saved yet");

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (
      closedWords ||
      sending.pending ||
      !problems.check() ||
      closingCents === null
    ) {
      return;
    }

    const body: Statement = {
      legalEntityId,
      bankAccountId,
      reconciliationId: existing?.reconciliationId ?? null,
      endDate,
      closingCents,
      openingCents,
      openingList: opening ? items.flatMap((item) => itemOf(item) ?? []) : [],
      expectedRevision: existing?.revision ?? 0,
    };

    sending.send({ kind: "statement", body });
  };

  return (
    <form
      noValidate
      onSubmit={submit}
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4 rounded-lg border border-border p-4"
    >
      <div className="flex flex-col gap-1">
        <h3 id={`${id}-title`} className="text-sm font-medium">
          What the statement says
        </h3>
        <p className="text-sm text-muted-foreground">
          Copy both from the bank’s own statement.
          {after ? ` It follows the one that ended ${dayName(after)}.` : null}
        </p>
      </div>
      {missing}
      <div className="grid items-start gap-3 sm:grid-cols-2">
        <TextField
          id={`${id}-end`}
          label="Last day of the statement"
          type="date"
          value={endDate}
          onChange={setEndDate}
          problem={problems.problemOf(`${id}-end`)}
          autoFocus
          required
        />
        <TextField
          id={`${id}-closing`}
          label="Closing balance"
          description="Put a minus in front if the account is overdrawn."
          inputMode="text"
          value={closing}
          onChange={setClosing}
          problem={problems.problemOf(`${id}-closing`)}
          required
        />
      </div>
      {before?.fromNothing ? (
        <TickBox
          id={`${id}-had-balance`}
          checked={hadBalance}
          onChange={setHadBalance}
          problem={undefined}
        >
          The bank account already had a balance when your books began
        </TickBox>
      ) : null}
      {opening ? (
        <OpeningFields
          id={id}
          opening={opening}
          balance={balance}
          items={items}
          problemOf={problems.problemOf}
          onBalance={setBalance}
          onItems={setItems}
        />
      ) : null}
      {existing ? (
        <p className="text-sm text-muted-foreground">
          With another last day, matches that hold something after it are taken
          apart.
        </p>
      ) : null}
      {missing ? null : children}
      {closedWords ? (
        <p role="note" className="text-sm font-medium">
          {closedWords} What you typed stays here until you close this form.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2 *:h-auto *:min-h-9 *:max-w-full *:whitespace-normal">
        {closedWords ? null : (
          <Button
            type="submit"
            disabled={sending.pending}
            focusableWhenDisabled
          >
            {sending.pending ? "Saving…" : "Save statement"}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          disabled={sending.pending}
          onClick={onCancel}
        >
          {closedWords ? "Close" : "Cancel"}
        </Button>
      </div>
    </form>
  );
}
