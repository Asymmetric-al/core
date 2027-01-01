"use client";

import {
  ENTRY_LINE_LIMIT,
  ENTRY_REFUSED,
} from "@asym/api/admin/accounting/entries-answer";
import type {
  AccountingEntries,
  AskedEntry,
  AskedLine,
  EntryDetail,
  EntryKind,
} from "@asym/api/admin/accounting/entries-answer";
import {
  ACTIVITY_REGIONS,
  EXPENSE_FUNCTIONS,
} from "@asym/api/admin/accounting/expense-answers";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { plainAmount } from "./amounts";
import { RadioQuestion, focusSoon } from "./books-form";
import { ChangeForm } from "./change-form";
import { ChoiceField } from "./choice-field";
import {
  GIFTS_NOTE,
  KIND_OPTIONS,
  PLACE_HELP,
  PRIVACY_NOTE,
  PURPOSE_HELP,
  PURPOSE_WORDS,
  REGION_WORDS,
  RESTRICTION_WORDS,
  amountsOf,
  dayProblem,
  emptyLine,
  oneLine,
  referenceProblem,
} from "./entries-words";
import { EntryLines } from "./entry-lines";
import { RestrictionField } from "./restriction-field";
import { TextField } from "./text-field";

import type { Choice } from "./choice-field";
import type { DraftLine } from "./entries-words";
import type { Sending } from "./use-change";
import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";

export interface EntryStart {
  date: string;
  accountId: string;
  amountCents: number;
}

export interface Writing {
  correction: AskedEntry["correction"];
  original: EntryDetail | null;
  start?: EntryStart;
}

function startingLines(start: EntryStart | undefined) {
  if (!start) {
    return [emptyLine(), emptyLine()];
  }

  const amount = plainAmount(Math.abs(start.amountCents));
  const isIn = start.amountCents > 0;

  return [
    emptyLine({
      accountId: start.accountId,
      [isIn ? "debit" : "credit"]: amount,
    }),
    emptyLine({ [isIn ? "credit" : "debit"]: amount }),
  ];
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

const PURPOSES = EXPENSE_FUNCTIONS.map((value) => ({
  value,
  label: PURPOSE_WORDS[value].question,
}));

const PLACES = ACTIVITY_REGIONS.map((value) => ({
  value,
  label: REGION_WORDS[value].title,
  note: REGION_WORDS[value].note,
}));

function useLineChoices(
  chart: AccountingChart,
  { rolesByHand, activityLocation }: AccountingEntries,
) {
  const accounts = chart.accounts.filter(({ accountRole }) =>
    rolesByHand.some((one) => one.accountRole === accountRole),
  );

  const roleOf = (accountId: string) =>
    accounts.find((one) => one.accountId === accountId)?.accountRole;

  return {
    placeHelp: PLACE_HELP[activityLocation],
    isExpense: ({ accountId }: DraftLine) => {
      const role = roleOf(accountId);

      return chart.kinds.some(
        ({ accountRole, accountClass }) =>
          accountRole === role && accountClass === "expense",
      );
    },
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
      const role = roleOf(accountId);

      const choices =
        rolesByHand.find((one) => one.accountRole === role)
          ?.donorRestrictions ?? [];

      return choices.length > 1 ? choices : [];
    },
  };
}

type LineChoices = ReturnType<typeof useLineChoices>;

const isRestricted = (
  { accountId, donorRestriction }: DraftLine,
  choices: LineChoices,
) =>
  donorRestriction === "with_donor_restrictions" &&
  choices.restrictionsOf(accountId).length > 0;

const lineIds = (id: string, { key }: DraftLine) => ({
  account: `${id}-${key}-account`,
  fund: `${id}-${key}-fund`,
  restriction: `${id}-${key}-restriction`,
  whichRestriction: `${id}-${key}-which-restriction`,
  purpose: `${id}-${key}-purpose`,
  place: `${id}-${key}-place`,
  debit: `${id}-${key}-debit`,
  credit: `${id}-${key}-credit`,
});

function askedLine(line: DraftLine, choices: LineChoices): AskedLine | null {
  const amounts = amountsOf(line);
  const restrictions = choices.restrictionsOf(line.accountId);

  const restriction =
    restrictions.find((one) => one === line.donorRestriction) ?? null;

  const restrictionKey = isRestricted(line, choices)
    ? line.restrictionKey
    : null;

  const isExpense = choices.isExpense(line);

  const expenseFunction = isExpense
    ? (EXPENSE_FUNCTIONS.find((one) => one === line.expenseFunction) ?? null)
    : null;

  const activityRegion = isExpense
    ? (ACTIVITY_REGIONS.find((one) => one === line.activityRegion) ?? null)
    : null;

  if (
    !amounts ||
    !line.accountId ||
    !line.fundId ||
    (restrictions.length > 0 && restriction === null) ||
    restrictionKey === "" ||
    (isExpense && (expenseFunction === null || activityRegion === null))
  ) {
    return null;
  }

  return {
    accountId: line.accountId,
    fundId: line.fundId,
    donorRestriction: restriction,
    restrictionKey,
    expenseFunction,
    activityRegion,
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

  const isExpense = choices.isExpense(line);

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
      id: ids.whichRestriction,
      message: needs(
        line.fundId !== "" &&
          isRestricted(line, choices) &&
          !line.restrictionKey,
        ENTRY_REFUSED.restriction_not_named,
      ),
    },
    {
      id: ids.whichRestriction,
      message: needs(
        isRestricted(line, choices) && line.onlyTakesOut && !line.debit.trim(),
        "This restriction no longer restricts, so it takes no new money. Enter a debit, or choose another one.",
      ),
    },
    {
      id: ids.purpose,
      message: needs(
        isExpense && !line.expenseFunction,
        ENTRY_REFUSED.expense_function_needed,
      ),
    },
    {
      id: ids.place,
      message: needs(
        isExpense && !line.activityRegion,
        ENTRY_REFUSED.activity_region_needed,
      ),
    },
    {
      id: !line.debit.trim() && line.credit.trim() ? ids.credit : ids.debit,
      message: needs(
        amountsOf(line) === null,
        "Enter one amount, as a debit or as a credit.",
      ),
    },
  ];
}

function LineFields({
  id,
  legalEntityId,
  line,
  place,
  choices,
  isNew,
  problemOf,
  onChange,
  onRemove,
}: {
  id: string;
  legalEntityId: string;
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
            onChange({
              ...line,
              accountId,
              donorRestriction: "",
              restrictionKey: "",
              onlyTakesOut: false,
            })
          }
          problem={problemOf(ids.account)}
          autoFocus={isNew}
          required
        />
        <ChoiceField
          id={ids.fund}
          label="Fund"
          placeholder="Choose a fund"
          choices={choices.funds}
          value={line.fundId}
          onChange={(fundId) =>
            onChange({
              ...line,
              fundId,
              restrictionKey: "",
              onlyTakesOut: false,
            })
          }
          problem={problemOf(ids.fund)}
          required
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
              required
            />
          </div>
        ) : null}
        {line.fundId && isRestricted(line, choices) ? (
          <div className="sm:col-span-2">
            <RestrictionField
              id={ids.whichRestriction}
              legalEntityId={legalEntityId}
              fundId={line.fundId}
              value={line.restrictionKey}
              takesOut={line.debit.trim() !== ""}
              onChange={(restrictionKey, restricted) =>
                onChange({ ...line, restrictionKey, onlyTakesOut: !restricted })
              }
              problem={problemOf(ids.whichRestriction)}
            />
          </div>
        ) : null}
        {choices.isExpense(line) ? (
          <>
            <ChoiceField
              id={ids.purpose}
              label="What was it for?"
              placeholder="Choose an answer"
              choices={PURPOSES}
              value={line.expenseFunction}
              onChange={(expenseFunction) =>
                onChange({ ...line, expenseFunction })
              }
              problem={problemOf(ids.purpose)}
              description={PURPOSE_HELP}
              required
            />
            <ChoiceField
              id={ids.place}
              label="Where was the activity?"
              placeholder="Choose a place"
              choices={PLACES}
              value={line.activityRegion}
              onChange={(activityRegion) =>
                onChange({ ...line, activityRegion })
              }
              problem={problemOf(ids.place)}
              description={choices.placeHelp}
              required
            />
          </>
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
          problem={problemOf(ids.credit)}
          inputMode="decimal"
        />
      </div>
    </li>
  );
}

export function EntryForm({
  id,
  writing: { correction, original, start },
  chart,
  entries,
  sending,
  lineLimit = ENTRY_LINE_LIMIT,
  onCancel,
  children,
}: {
  id: string;
  writing: Writing;
  chart: AccountingChart;
  entries: AccountingEntries;
  sending: Sending<AskedEntry>;
  lineLimit?: number;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const linesId = useId();
  const originalId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const [date, setDate] = useState(start?.date ?? entries.today);
  const [kind, setKind] = useState<EntryKind>("ordinary");
  const [reference, setReference] = useState("");
  const [lines, setLines] = useState(() => startingLines(start));
  const [added, setAdded] = useState<string | null>(null);
  const choices = useLineChoices(chart, entries);
  const form = correction ?? "entry";
  const reversing = correction === "reversal";

  const tooEarly =
    reversing && original !== null && date < original.entryDate
      ? "Use the date of the entry you reverse, or a later one."
      : undefined;

  const change = (next: DraftLine) =>
    setLines((now) => now.map((line) => (line.key === next.key ? next : line)));

  const add = () => {
    const expenses = lines.filter(choices.isExpense);
    const { expenseFunction, activityRegion } = expenses.at(-1) ?? emptyLine();

    const line = emptyLine({
      fundId: lines.at(-1)?.fundId ?? "",
      expenseFunction,
      activityRegion,
    });

    setAdded(line.key);
    setLines((now) => [...now, line]);
  };

  const remove = (key: string) => {
    setLines((now) => now.filter((line) => line.key !== key));
    focusSoon(addButton);
  };

  const askedEntry = (reason: string): AskedEntry => {
    const words = {
      entryDate: date,
      entryKind: kind,
      reason: oneLine(reason),
      reference: oneLine(reference) || null,
    };

    if (reversing && original) {
      return { ...words, correction, correctsEntryId: original.entryId };
    }

    const asked = lines.flatMap((line) => askedLine(line, choices) ?? []);

    return correction === "adjustment" && original
      ? {
          ...words,
          correction,
          correctsEntryId: original.entryId,
          lines: asked,
        }
      : { ...words, correction: null, lines: asked };
  };

  return (
    <ChangeForm
      id={id}
      title={TITLES[form]}
      description={`${DESCRIPTIONS[form]} ${PRIVACY_NOTE}`}
      reasonLabel="Why are you making this entry?"
      submitLabel="Check entry"
      pendingLabel="Checking…"
      sending={sending}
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
      changeOf={askedEntry}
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
                required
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
            required
          />
          {original ? (
            <section
              aria-labelledby={originalId}
              className="flex flex-col gap-2"
            >
              <h4 id={originalId} className="text-sm font-medium">
                The entry you correct
              </h4>
              <EntryLines lines={original.lines} funds={original.funds} />
            </section>
          ) : null}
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
                    legalEntityId={chart.legalEntityId}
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
              {lines.length < lineLimit ? (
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
