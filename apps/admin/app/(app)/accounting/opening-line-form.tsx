"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";
import { z } from "zod";

import { OPENING_TEXT_LIMITS } from "@asym/api/admin/accounting/opening-package";

import { plainAmount } from "./amounts";
import { useProblems } from "./bank-forms";
import { RadioQuestion } from "./books-form";
import { hasText } from "./chart-words";
import { ChoiceField } from "./choice-field";
import { oneLine } from "./entries-words";
import { LockedFields } from "./locked-fields";
import { sideOf } from "./opening-file";
import {
  OPENING_PRIVACY,
  SHOWS_WORDS,
  openingAccounts,
  questionsOf,
} from "./opening-words";
import { TextField } from "./text-field";

import type { AccountKind } from "@asym/api/admin/accounting/chart-answer";
import type { ChartEntry } from "@asym/api/admin/accounting/native-choices";
import type { OpeningReview } from "@asym/api/admin/accounting/opening-answer";
import type { OpeningLine } from "@asym/api/admin/accounting/opening-package";

const DURATIONS = [
  { value: "spent", title: "Until it’s spent on that purpose" },
  { value: "until", title: "Until a date" },
  { value: "forever", title: "Forever: the money itself is never spent" },
];

const DAY_EFFECTS = [
  { value: "free", title: "Yes, even if it isn’t spent on that purpose" },
  { value: "spent_too", title: "No, it must also be spent on that purpose" },
];

const GIFT_PLACES = [
  { value: "asym", title: "Yes, it’s in Contributions" },
  { value: "earlier", title: "No, it’s only in our own records" },
];

const ABOVE_A_GIFT = [
  { value: "asym", title: "Yes, and the gift is in Contributions" },
  { value: "earlier", title: "Yes, and the gift is only in our own records" },
  { value: "no", title: "No" },
];

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/giu;

const giftIdIn = (text: string) =>
  z.guid().safeParse(text.match(UUID)?.at(-1)?.toLowerCase()).data ?? null;

const sides = (cents: number | null) => ({
  debit: cents !== null && cents >= 0 ? plainAmount(cents) : "",
  credit: cents !== null && cents < 0 ? plainAmount(-cents) : "",
});

function durationOf({ perpetual, endsOn }: OpeningLine) {
  if (endsOn !== null) {
    return "until";
  }

  const lasts = perpetual ? "forever" : "spent";

  return perpetual === null ? undefined : lasts;
}

function dayEffectOf({ dateAlone = null }: OpeningLine) {
  const effect = dateAlone ? "free" : "spent_too";

  return dateAlone === null ? undefined : effect;
}

function giftPlaceOf({ giftId, giftReference }: OpeningLine) {
  if (giftId !== null) {
    return "asym";
  }

  return giftReference === null ? undefined : "earlier";
}

const draftOf = (line: OpeningLine | null) => ({
  account: line?.account ?? "",
  fundId: line?.fundId ?? "",
  closing: sides(line?.closingBalance ?? null),
  opening: sides(line?.balance ?? null),
  source: line?.source ?? "",
  reason: line?.reason ?? "",
  purpose: line?.purpose ?? "",
  duration: line ? durationOf(line) : undefined,
  endsOn: line?.endsOn ?? "",
  dayEffect: line ? dayEffectOf(line) : undefined,
  hadDateAnswer: line === null || line.dateAlone !== undefined,
  fileId: line?.fileId ?? "",
  giftPlace: line ? giftPlaceOf(line) : undefined,
  gift: line?.giftId ?? line?.giftReference ?? "",
});

type Draft = ReturnType<typeof draftOf>;

const AMOUNT = "Enter one amount, such as 1250.00, as a debit or as a credit.";

const textProblem = (text: string, limit: number) =>
  text.trim() && !hasText(oneLine(text), limit)
    ? `Keep this to ${limit} characters or fewer.`
    : undefined;

const NO_FILE = "none";

function fileHint({ filesCanBeAdded, files }: OpeningReview) {
  if (filesCanBeAdded) {
    return "You add files under “Files that show your balances”.";
  }

  return files.length > 0
    ? "New files can’t be added yet. Choose one that is here, or save this line now and choose its file once that opens."
    : "Files can’t be added yet. You can save this line now, and choose its file once that opens.";
}

const opensDifferently = (
  { closing, opening }: Pick<Draft, "closing" | "opening">,
  oldBooks: boolean,
) =>
  oldBooks &&
  sideOf(closing.debit, closing.credit) !==
    sideOf(opening.debit, opening.credit);

const NO_QUESTIONS = {
  restricted: false,
  bills: false,
  gift: false,
  aboveGift: false,
};

type Questions = ReturnType<typeof questionsOf>;

const namesGift = ({ gift, aboveGift }: Questions) => gift || aboveGift;

const owesNothing = (
  { opening, giftPlace }: Pick<Draft, "opening" | "giftPlace">,
  { aboveGift }: Questions,
) =>
  aboveGift &&
  (giftPlace === "asym" || giftPlace === "earlier") &&
  sideOf(opening.debit, opening.credit) === 0;

function lineOfDraft(
  draft: Draft,
  asks: Questions,
  oldBooks: boolean,
): OpeningLine {
  const balance = sideOf(draft.opening.debit, draft.opening.credit) ?? null;

  const closingBalance = oldBooks
    ? (sideOf(draft.closing.debit, draft.closing.credit) ?? null)
    : null;

  const words = (text: string) => oneLine(text) || null;
  const until = draft.duration === "until";

  return {
    account: draft.account || null,
    fundId: draft.fundId || null,
    balance,
    closingBalance,
    source: oldBooks ? null : words(draft.source),
    reason:
      opensDifferently(draft, oldBooks) || owesNothing(draft, asks)
        ? words(draft.reason)
        : null,
    purpose: asks.restricted ? words(draft.purpose) : null,
    endsOn: asks.restricted && until ? draft.endsOn : null,
    ...(asks.restricted && until && draft.dayEffect !== undefined
      ? { dateAlone: draft.dayEffect === "free" }
      : draft.hadDateAnswer && { dateAlone: null }),
    perpetual:
      asks.restricted && draft.duration !== undefined
        ? draft.duration === "forever"
        : null,
    fileId: draft.fileId || null,
    giftId:
      namesGift(asks) && draft.giftPlace === "asym"
        ? giftIdIn(draft.gift)
        : null,
    giftReference:
      namesGift(asks) && draft.giftPlace === "earlier"
        ? words(draft.gift)
        : null,
  };
}

const amountField = (id: string, { debit, credit }: Draft["opening"]) =>
  debit.trim() || !credit.trim() ? `${id}-debit` : `${id}-credit`;

function problemsOf(
  id: string,
  draft: Draft,
  asks: Questions,
  oldBooks: boolean,
) {
  const amount = ({ debit, credit }: Draft["opening"]) =>
    sideOf(debit, credit) === undefined ? AMOUNT : undefined;

  const wrongDay =
    draft.duration === "until" && !z.iso.date().safeParse(draft.endsOn).success
      ? "Enter the last day of the restriction."
      : undefined;

  const asksWhy = opensDifferently(draft, oldBooks) || owesNothing(draft, asks);

  const names = draft.giftPlace === "asym" || draft.giftPlace === "earlier";

  const wrongAddress =
    giftIdIn(draft.gift) === null
      ? "Paste the address of the gift’s page in Contributions."
      : undefined;

  const wrongGift =
    draft.giftPlace === "asym"
      ? wrongAddress
      : textProblem(draft.gift, OPENING_TEXT_LIMITS.giftReference);

  return [
    {
      id: amountField(`${id}-closing`, draft.closing),
      message: oldBooks ? amount(draft.closing) : undefined,
    },
    {
      id: amountField(`${id}-opening`, draft.opening),
      message: amount(draft.opening),
    },
    {
      id: `${id}-reason`,
      message: asksWhy
        ? textProblem(draft.reason, OPENING_TEXT_LIMITS.reason)
        : undefined,
    },
    {
      id: `${id}-source`,
      message: oldBooks
        ? undefined
        : textProblem(draft.source, OPENING_TEXT_LIMITS.source),
    },
    {
      id: `${id}-purpose`,
      message: asks.restricted
        ? textProblem(draft.purpose, OPENING_TEXT_LIMITS.purpose)
        : undefined,
    },
    { id: `${id}-endsOn`, message: asks.restricted ? wrongDay : undefined },
    {
      id: `${id}-gift`,
      message: namesGift(asks) && names ? wrongGift : undefined,
    },
  ];
}

function AmountPair({
  id,
  title,
  description,
  value,
  problem,
  onChange,
}: {
  id: string;
  title: string;
  description?: string;
  value: Draft["opening"];
  problem: string | undefined;
  onChange: (value: Draft["opening"]) => void;
}) {
  const wrongField = problem ? amountField(id, value) : undefined;

  const problemsAt = (field: string) => ({
    problem: wrongField === field ? problem : undefined,
    problemAt: wrongField === field ? undefined : wrongField,
  });

  return (
    <div
      role="group"
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-2"
    >
      <div className="flex flex-col gap-1 text-sm">
        <h5 id={`${id}-title`} className="font-medium">
          {title}
        </h5>
        {description ? (
          <p className="text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <div className="grid items-start gap-3 sm:grid-cols-2">
        <TextField
          id={`${id}-debit`}
          label="Debit"
          value={value.debit}
          onChange={(debit) => onChange({ ...value, debit })}
          {...problemsAt(`${id}-debit`)}
          inputMode="decimal"
        />
        <TextField
          id={`${id}-credit`}
          label="Credit"
          value={value.credit}
          onChange={(credit) => onChange({ ...value, credit })}
          {...problemsAt(`${id}-credit`)}
          inputMode="decimal"
        />
      </div>
    </div>
  );
}

export function OpeningLineForm({
  title,
  line,
  fundId,
  review,
  chart,
  kinds,
  pending,
  onSave,
  onCancel,
  children,
}: {
  title: string;
  line: OpeningLine | null;
  fundId?: string | undefined;
  review: OpeningReview;
  chart: readonly ChartEntry[];
  kinds: readonly AccountKind[];
  pending: boolean;
  onSave: (line: OpeningLine) => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();

  const [draft, setDraft] = useState(() => {
    const given = draftOf(line);

    return { ...given, fundId: given.fundId || (fundId ?? "") };
  });

  const change = (next: Partial<Draft>) =>
    setDraft((now) => ({ ...now, ...next }));

  const accounts = openingAccounts(chart, kinds);
  const chosen = chart.find(({ number }) => number === draft.account);
  const asks = chosen ? questionsOf(chosen.accountRole) : NO_QUESTIONS;
  const oldBooks = review.outsideBooks === "exist";

  const differs = opensDifferently(draft, oldBooks);

  const problems = useProblems(problemsOf(id, draft, asks, oldBooks));
  const missing = problems.list("This line can’t be saved yet");

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!pending && problems.check()) {
      onSave(lineOfDraft(draft, asks, oldBooks));
    }
  };

  const evidence = {
    none: "Which file shows this? (optional)",
    restricted: "Which file proves this restriction?",
    bills: "Which file lists the unpaid bills?",
  };

  const evidenceFor = asks.bills ? "bills" : "none";

  return (
    <form
      noValidate
      onSubmit={submit}
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4 rounded-lg border border-border p-4"
    >
      <div className="flex flex-col gap-1">
        <h4 id={`${id}-title`} className="text-sm font-medium wrap-anywhere">
          {title}
        </h4>
        <p className="text-sm text-muted-foreground">
          You can save a line before you know everything about it.{" "}
          {OPENING_PRIVACY}
        </p>
      </div>
      {missing}
      <LockedFields locked={pending}>
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <ChoiceField
            id={`${id}-account`}
            label="Account"
            placeholder="Choose an account"
            choices={accounts.map(({ number, name }) => ({
              value: number,
              label: `${number} ${name}`,
            }))}
            value={draft.account}
            onChange={(account) => change({ account })}
            autoFocus
          />
          <ChoiceField
            id={`${id}-fund`}
            label="Fund"
            placeholder="Choose a fund"
            choices={review.fundChoices.map((fund) => ({
              value: fund.fundId,
              label: fund.fundName,
            }))}
            value={draft.fundId}
            onChange={(chosenFund) => change({ fundId: chosenFund })}
          />
        </div>
        {oldBooks ? (
          <AmountPair
            id={`${id}-closing`}
            title="Closing balance in the old books"
            value={draft.closing}
            problem={problems.problemOf(
              amountField(`${id}-closing`, draft.closing),
            )}
            onChange={(closing) =>
              setDraft((now) => ({
                ...now,
                closing,
                opening:
                  now.opening.debit === now.closing.debit &&
                  now.opening.credit === now.closing.credit
                    ? closing
                    : now.opening,
              }))
            }
          />
        ) : null}
        <AmountPair
          id={`${id}-opening`}
          title="Opening balance in Asym"
          {...(oldBooks
            ? { description: "It follows the old books until you change it." }
            : {})}
          value={draft.opening}
          problem={problems.problemOf(
            amountField(`${id}-opening`, draft.opening),
          )}
          onChange={(opening) => change({ opening })}
        />
        {differs ? (
          <TextField
            id={`${id}-reason`}
            label="Why does it open with a different balance?"
            value={draft.reason}
            onChange={(reason) => change({ reason })}
            problem={problems.problemOf(`${id}-reason`)}
            multiline
          />
        ) : null}
        {oldBooks ? null : (
          <TextField
            id={`${id}-source`}
            label="Where does this figure come from?"
            description="Such as the bank statement of December 2026."
            value={draft.source}
            onChange={(source) => change({ source })}
            problem={problems.problemOf(`${id}-source`)}
          />
        )}
        {asks.restricted ? (
          <>
            <TextField
              id={`${id}-purpose`}
              label="What did donors restrict this money to?"
              description="One line holds one restriction. Add another line for another one."
              value={draft.purpose}
              onChange={(purpose) => change({ purpose })}
              problem={problems.problemOf(`${id}-purpose`)}
              multiline
            />
            <RadioQuestion
              id={`${id}-duration`}
              question="How long does the restriction last?"
              options={DURATIONS}
              value={draft.duration}
              onChange={(duration) => change({ duration })}
              problem={undefined}
            />
            {draft.duration === "until" ? (
              <>
                <div className="w-full sm:w-56">
                  <TextField
                    id={`${id}-endsOn`}
                    label="Last day"
                    type="date"
                    value={draft.endsOn}
                    onChange={(endsOn) => change({ endsOn })}
                    problem={problems.problemOf(`${id}-endsOn`)}
                    required
                  />
                </div>
                <RadioQuestion
                  id={`${id}-dayEffect`}
                  question="Is the money free as soon as that day has passed?"
                  options={DAY_EFFECTS}
                  value={draft.dayEffect}
                  onChange={(dayEffect) => change({ dayEffect })}
                  problem={undefined}
                />
              </>
            ) : null}
          </>
        ) : null}
        {namesGift(asks) ? (
          <>
            <RadioQuestion
              id={`${id}-giftPlace`}
              question={
                asks.aboveGift
                  ? "Is this what a dispute took above its gift?"
                  : "Is the gift this is about in Asym?"
              }
              options={asks.aboveGift ? ABOVE_A_GIFT : GIFT_PLACES}
              value={draft.giftPlace}
              onChange={(giftPlace) => change({ giftPlace, gift: "" })}
              problem={undefined}
            />
            {draft.giftPlace && draft.giftPlace !== "no" ? (
              <TextField
                id={`${id}-gift`}
                label={
                  draft.giftPlace === "asym"
                    ? "Address of the gift’s page"
                    : "How your records name this gift"
                }
                description={
                  draft.giftPlace === "asym"
                    ? "Open the gift in Contributions and copy the address of the page."
                    : "Such as a number or a month. Don’t write who gave it."
                }
                value={draft.gift}
                onChange={(gift) => change({ gift })}
                problem={problems.problemOf(`${id}-gift`)}
              />
            ) : null}
            {owesNothing(draft, asks) && !differs ? (
              <TextField
                id={`${id}-reason`}
                label="Why does nobody owe you this?"
                value={draft.reason}
                onChange={(reason) => change({ reason })}
                problem={problems.problemOf(`${id}-reason`)}
                multiline
              />
            ) : null}
          </>
        ) : null}
        <ChoiceField
          id={`${id}-file`}
          label={evidence[asks.restricted ? "restricted" : evidenceFor]}
          placeholder={
            review.files.length > 0 ? "Choose a file" : "No file here yet"
          }
          choices={[
            ...(draft.fileId ? [{ value: NO_FILE, label: "No file" }] : []),
            ...review.files.map(({ fileId, label, shows }) => ({
              value: fileId,
              label,
              note: SHOWS_WORDS[shows],
            })),
          ]}
          value={draft.fileId}
          onChange={(fileId) =>
            change({ fileId: fileId === NO_FILE ? "" : fileId })
          }
          description={fileHint(review)}
        />
      </LockedFields>
      {missing ? null : children}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending} focusableWhenDisabled>
          {pending ? "Saving…" : "Save line"}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={pending}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
