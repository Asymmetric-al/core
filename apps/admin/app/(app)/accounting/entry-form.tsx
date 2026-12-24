"use client";

import { ENTRY_LINE_LIMIT } from "@asym/api/admin/accounting/entries-answer";
import type {
  AccountingEntries,
  AskedEntry,
  AskedLine,
  EntryDetail,
  EntryKind,
} from "@asym/api/admin/accounting/entries-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { RadioQuestion } from "./books-form";
import { ChangeForm } from "./change-form";
import { ChoiceField } from "./choice-field";
import {
  GIFTS_NOTE,
  KIND_OPTIONS,
  PRIVACY_NOTE,
  RESTRICTION_WORDS,
  amountsOf,
  dayProblem,
  emptyLine,
  oneLine,
  referenceProblem,
} from "./entries-words";
import { TextField } from "./text-field";

import type { Choice } from "./choice-field";
import type { DraftLine } from "./entries-words";
import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";

export interface Writing {
  correction: AskedEntry["correction"];
  original: EntryDetail | null;
}

const TITLES = {
  entry: "New entry",
  adjustment: "Post a correction",
  reversal: "Reverse this entry",
};

const DESCRIPTIONS = {
  entry: GIFTS_NOTE,
  adjustment: `This entry is linked to the one it corrects, and both stay. ${GIFTS_NOTE}`,
  reversal:
    "The reversal has the same lines with debit and credit swapped. Both entries stay.",
};

function useLineChoices(
  chart: AccountingChart,
  { rolesByHand }: AccountingEntries,
  original: EntryDetail | null,
) {
  const usedBefore = new Set(
    original?.lines.map(({ accountNumber }) => accountNumber),
  );

  const accounts = chart.accounts.filter(
    ({ accountRole, number, retiredAt }) =>
      rolesByHand.some((one) => one.accountRole === accountRole) &&
      (retiredAt === null || usedBefore.has(number)),
  );

  return {
    accounts: accounts.map(
      ({ accountId, number, name, retiredAt }): Choice => ({
        value: accountId,
        label: `${number} ${name}${retiredAt === null ? "" : " (retired)"}`,
      }),
    ),
    funds: chart.funds.map(({ fundId, name, isActive }): Choice => ({
      value: fundId,
      label: isActive ? name : `${name} (closed)`,
    })),
    restrictionsOf: (accountId: string) => {
      const account = accounts.find((one) => one.accountId === accountId);

      const choices =
        rolesByHand.find((one) => one.accountRole === account?.accountRole)
          ?.donorRestrictions ?? [];

      return choices.length > 1 ? choices : [];
    },
  };
}

type LineChoices = ReturnType<typeof useLineChoices>;

const lineIds = (id: string, { key }: DraftLine) => ({
  account: `${id}-${key}-account`,
  fund: `${id}-${key}-fund`,
  restriction: `${id}-${key}-restriction`,
  debit: `${id}-${key}-debit`,
  credit: `${id}-${key}-credit`,
});

function askedLine(line: DraftLine, choices: LineChoices): AskedLine | null {
  const amounts = amountsOf(line);
  const restrictions = choices.restrictionsOf(line.accountId);

  const restriction =
    restrictions.find((one) => one === line.donorRestriction) ?? null;

  if (
    !amounts ||
    !line.accountId ||
    !line.fundId ||
    (restrictions.length > 0 && restriction === null)
  ) {
    return null;
  }

  return {
    accountId: line.accountId,
    fundId: line.fundId,
    donorRestriction: restriction,
    ...amounts,
  };
}

function lineProblems(
  id: string,
  line: DraftLine,
  place: number,
  choices: LineChoices,
) {
  const ids = lineIds(id, line);

  const needs = (wrong: boolean, message: string) =>
    wrong ? `Line ${place}: ${message}` : undefined;

  return [
    { id: ids.account, message: needs(!line.accountId, "Choose an account.") },
    {
      id: ids.restriction,
      message: needs(
        choices.restrictionsOf(line.accountId).length > 0 &&
          !line.donorRestriction,
        "Say whether donors restricted it.",
      ),
    },
    { id: ids.fund, message: needs(!line.fundId, "Choose a fund.") },
    {
      id: ids.debit,
      message: needs(
        amountsOf(line) === null,
        "Enter one amount, as a debit or as a credit.",
      ),
    },
  ];
}

function LineFields({
  id,
  line,
  place,
  choices,
  isNew,
  problemOf,
  onChange,
  onRemove,
}: {
  id: string;
  line: DraftLine;
  place: number;
  choices: LineChoices;
  isNew: boolean;
  problemOf: (id: string) => string | undefined;
  onChange: (line: DraftLine) => void;
  onRemove: (() => void) | null;
}) {
  const ids = lineIds(id, line);
  const restrictions = choices.restrictionsOf(line.accountId);

  return (
    <li className="flex flex-col gap-3 py-4">
      <div className="flex min-h-8 items-center justify-between gap-4">
        <h4 id={`${id}-${line.key}`} className="text-sm font-medium">
          Line {place}
        </h4>
        {onRemove ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Remove line ${place}`}
            onClick={onRemove}
          >
            Remove
          </Button>
        ) : null}
      </div>
      <div
        role="group"
        aria-labelledby={`${id}-${line.key}`}
        className="grid items-start gap-3 sm:grid-cols-2"
      >
        <ChoiceField
          id={ids.account}
          label="Account"
          placeholder="Choose an account"
          choices={choices.accounts}
          value={line.accountId}
          onChange={(accountId) =>
            onChange({ ...line, accountId, donorRestriction: "" })
          }
          problem={problemOf(ids.account)}
          autoFocus={isNew}
        />
        <ChoiceField
          id={ids.fund}
          label="Fund"
          placeholder="Choose a fund"
          choices={choices.funds}
          value={line.fundId}
          onChange={(fundId) => onChange({ ...line, fundId })}
          problem={problemOf(ids.fund)}
        />
        {restrictions.length > 0 ? (
          <div className="sm:col-span-2">
            <ChoiceField
              id={ids.restriction}
              label="Did donors restrict it?"
              placeholder="Choose an answer"
              choices={restrictions.map((value) => ({
                value,
                label: RESTRICTION_WORDS[value] ?? "",
              }))}
              value={line.donorRestriction}
              onChange={(donorRestriction) =>
                onChange({ ...line, donorRestriction })
              }
              problem={problemOf(ids.restriction)}
            />
          </div>
        ) : null}
        <TextField
          id={ids.debit}
          label="Debit"
          value={line.debit}
          onChange={(debit) => onChange({ ...line, debit })}
          problem={problemOf(ids.debit)}
          inputMode="decimal"
        />
        <TextField
          id={ids.credit}
          label="Credit"
          value={line.credit}
          onChange={(credit) => onChange({ ...line, credit })}
          problem={undefined}
          inputMode="decimal"
        />
      </div>
    </li>
  );
}

export function EntryForm({
  id,
  writing: { correction, original },
  chart,
  entries,
  pending,
  onCheck,
  onCancel,
  children,
}: {
  id: string;
  writing: Writing;
  chart: AccountingChart;
  entries: AccountingEntries;
  pending: boolean;
  onCheck: (entry: AskedEntry) => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const linesId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const [date, setDate] = useState(entries.today);
  const [kind, setKind] = useState<EntryKind>("ordinary");
  const [reference, setReference] = useState("");
  const [lines, setLines] = useState(() => [emptyLine(), emptyLine()]);
  const [added, setAdded] = useState<string | null>(null);
  const choices = useLineChoices(chart, entries, original);
  const form = correction ?? "entry";
  const reversing = correction === "reversal";

  const tooEarly =
    reversing && original !== null && date < original.entryDate
      ? "Use the date of the entry you reverse, or a later one."
      : undefined;

  const change = (next: DraftLine) =>
    setLines((now) => now.map((line) => (line.key === next.key ? next : line)));

  const add = () => {
    const line = emptyLine(lines.at(-1)?.fundId);
    setAdded(line.key);
    setLines((now) => [...now, line]);
  };

  const remove = (key: string) => {
    setLines((now) => now.filter((line) => line.key !== key));
    addButton.current?.focus();
  };

  const check = (reason: string) => {
    const words = {
      entryDate: date,
      entryKind: kind,
      reason: oneLine(reason),
      reference: oneLine(reference) || null,
    };

    if (reversing && original) {
      onCheck({ ...words, correction, correctsEntryId: original.entryId });

      return;
    }

    const asked = lines.flatMap((line) => askedLine(line, choices) ?? []);

    if (correction === "adjustment" && original) {
      onCheck({
        ...words,
        correction,
        correctsEntryId: original.entryId,
        lines: asked,
      });
    } else {
      onCheck({ ...words, correction: null, lines: asked });
    }
  };

  return (
    <ChangeForm
      id={id}
      title={TITLES[form]}
      description={`${DESCRIPTIONS[form]} ${PRIVACY_NOTE}`}
      reasonLabel="Why are you making this entry?"
      submitLabel="Check entry"
      pendingLabel="Checking…"
      pending={pending}
      problems={[
        {
          id: `${id}-date`,
          message: dayProblem(date, entries.today) ?? tooEarly,
        },
        { id: `${id}-reference`, message: referenceProblem(reference) },
        ...(reversing
          ? []
          : lines.flatMap((line, index) =>
              lineProblems(id, line, index + 1, choices),
            )),
      ]}
      onSubmit={check}
      onCancel={onCancel}
      renderFields={(problemOf) => (
        <>
          <div className="flex flex-wrap items-start gap-3">
            <div className="w-full sm:w-56">
              <TextField
                id={`${id}-date`}
                label="Date"
                value={date}
                onChange={setDate}
                problem={problemOf(`${id}-date`)}
                type="date"
                autoFocus
              />
            </div>
            <div className="min-w-0 flex-1 basis-56">
              <TextField
                id={`${id}-reference`}
                label="Reference (optional)"
                value={reference}
                onChange={setReference}
                problem={problemOf(`${id}-reference`)}
              />
            </div>
          </div>
          <RadioQuestion
            id={`${id}-kind`}
            question="What kind of entry is it?"
            description="A soft-closed month only takes the last two, from someone with the right to adjust it."
            options={KIND_OPTIONS}
            value={kind}
            onChange={(value) => {
              const next = KIND_OPTIONS.find((one) => one.value === value);

              if (next) {
                setKind(next.value);
              }
            }}
            problem={undefined}
          />
          {reversing ? null : (
            <section aria-labelledby={linesId} className="flex flex-col gap-2">
              <div className="flex flex-col gap-1">
                <h4 id={linesId} className="text-sm font-medium">
                  Lines
                </h4>
                <p className="text-sm text-muted-foreground">
                  Debits and credits must be equal within each fund.
                </p>
              </div>
              <ul
                aria-labelledby={linesId}
                className="flex flex-col divide-y divide-border"
              >
                {lines.map((line, index) => (
                  <LineFields
                    key={line.key}
                    id={id}
                    line={line}
                    place={index + 1}
                    choices={choices}
                    isNew={line.key === added}
                    problemOf={problemOf}
                    onChange={change}
                    onRemove={lines.length > 2 ? () => remove(line.key) : null}
                  />
                ))}
              </ul>
              {lines.length < ENTRY_LINE_LIMIT ? (
                <Button
                  ref={addButton}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="self-start"
                  onClick={add}
                >
                  Add line
                </Button>
              ) : null}
            </section>
          )}
        </>
      )}
    >
      {children}
    </ChangeForm>
  );
}
