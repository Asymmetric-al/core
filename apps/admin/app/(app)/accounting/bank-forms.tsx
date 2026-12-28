"use client";

import type {
  BankAccount,
  BankDirection,
  BankObservation,
  BankStatement,
} from "@asym/api/admin/accounting/bank-answer";
import { BANK_REFUSED } from "@asym/api/admin/accounting/bank-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useRef, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { ProblemSummary, RadioQuestion, focusSoon } from "./books-form";
import {
  DIRECTIONS,
  accountName,
  bankAmount,
  bankDayProblem,
  currencyChoices,
  labelProblem,
  last4Problem,
  minorOf,
} from "./bank-words";
import { ChangeForm } from "./change-form";
import { ChoiceField } from "./choice-field";
import { PRIVACY_NOTE } from "./entries-words";
import { useDayName } from "./moment";
import { TextField } from "./text-field";

import type { BankChange } from "./bank-api";
import type { ShownProblem } from "./books-form";
import type { Sending } from "./use-change";

export interface MaybeProblem {
  id: string;
  message: string | undefined;
}

export function useProblems(given: readonly MaybeProblem[]) {
  const summary = useRef<HTMLDivElement>(null);
  const [checked, setChecked] = useState(false);

  const now = given.flatMap(({ id, message }): ShownProblem[] =>
    message === undefined ? [] : [{ id, message }],
  );

  return {
    problemOf: (id: string) =>
      checked ? now.find((problem) => problem.id === id)?.message : undefined,
    check: () => {
      if (now.length > 0) {
        setChecked(true);
        focusSoon(summary);
      }

      return now.length === 0;
    },
    list: (title: string) =>
      checked && now.length > 0 ? (
        <ProblemSummary ref={summary} title={title} problems={now} />
      ) : null,
  };
}

export function AccountForm({
  legalEntityId,
  sending,
  onCancel,
  children,
}: {
  legalEntityId: string;
  sending: Sending<BankChange>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const [label, setLabel] = useState("");
  const [last4, setLast4] = useState("");
  const [currency, setCurrency] = useState("usd");

  const problems = useProblems([
    { id: `${id}-label`, message: labelProblem(label) },
    { id: `${id}-last4`, message: last4Problem(last4) },
  ]);

  const missing = problems.list("This can’t be saved yet");

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!sending.pending && problems.check()) {
      sending.send({
        kind: "account",
        body: {
          legalEntityId,
          label: label.trim(),
          last4: last4.trim() || null,
          currency,
        },
      });
    }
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
          Add a bank account
        </h3>
        <p className="text-sm text-muted-foreground">
          This only gives your bank activity a place. Asym doesn’t connect to
          your bank.
        </p>
      </div>
      {missing}
      <TextField
        id={`${id}-label`}
        label="Name"
        description="What your team calls it, such as Operating account. Leave the account number out."
        value={label}
        onChange={setLabel}
        problem={problems.problemOf(`${id}-label`)}
        autoFocus
      />
      <TextField
        id={`${id}-last4`}
        label="Last four digits (optional)"
        description="Asym uses them to notice a file of another account."
        value={last4}
        onChange={setLast4}
        problem={problems.problemOf(`${id}-last4`)}
        inputMode="numeric"
      />
      <ChoiceField
        id={`${id}-currency`}
        label="Currency"
        choices={currencyChoices}
        value={currency}
        onChange={setCurrency}
      />
      {missing ? null : children}
      <div className="flex flex-wrap gap-2 *:h-auto *:min-h-9 *:max-w-full *:whitespace-normal">
        <Button type="submit" disabled={sending.pending} focusableWhenDisabled>
          {sending.pending ? "Saving…" : "Add bank account"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={sending.pending}
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

const DIRECTION_OPTIONS: readonly { value: BankDirection; title: string }[] = [
  { value: "money_in", title: "Money came in" },
  { value: "money_out", title: "Money went out" },
];

const plainAmountOf = (minor: number, currency: string) =>
  bankAmount(minor, currency).replaceAll(/[^\d.,]/gu, "");

export function ConfirmForm({
  legalEntityId,
  accounts,
  today,
  replaces,
  sending,
  onCancel,
  children,
}: {
  legalEntityId: string;
  accounts: readonly BankAccount[];
  today: string;
  replaces: BankObservation | null;
  sending: Sending<BankChange>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const [only, ...others] = accounts;

  const [accountId, setAccountId] = useState(
    replaces?.bankAccountId ??
      (others.length === 0 ? only?.bankAccountId : undefined) ??
      "",
  );

  const [day, setDay] = useState(replaces?.bankDate ?? "");

  const [amount, setAmount] = useState(() =>
    replaces ? plainAmountOf(replaces.amountMinor, replaces.currency) : "",
  );

  const [direction, setDirection] = useState<BankDirection | undefined>(
    replaces?.direction,
  );

  const account = accounts.find((one) => one.bankAccountId === accountId);
  const amountMinor = account ? minorOf(amount, account.currency) : null;
  const amountMissing = account ? amountMinor === null : amount.trim() === "";

  return (
    <ChangeForm
      id={id}
      title={replaces ? "Replace this confirmation" : "Confirm by hand"}
      description={`Use this for money you know moved at the bank and have no statement for yet. It always shows as confirmed by hand, not as part of a statement. ${PRIVACY_NOTE}`}
      reasonLabel="How do you know this?"
      submitLabel={replaces ? "Replace confirmation" : "Save confirmation"}
      sending={sending}
      problems={[
        {
          id: `${id}-account`,
          message: account ? undefined : "Choose a bank account.",
        },
        { id: `${id}-date`, message: bankDayProblem(day, today) },
        {
          id: `${id}-direction`,
          message: direction ? undefined : BANK_REFUSED.direction_missing,
        },
        {
          id: `${id}-amount`,
          message: amountMissing ? BANK_REFUSED.amount_invalid : undefined,
        },
      ]}
      changeOf={(explanation): BankChange | null =>
        direction && amountMinor !== null
          ? {
              kind: "confirm",
              body: {
                legalEntityId,
                bankAccountId: accountId,
                bankDate: day,
                direction,
                amountMinor,
                explanation,
                replacesObservationId: replaces?.observationId ?? null,
              },
            }
          : null
      }
      onCancel={onCancel}
      renderFields={(problemOf) => (
        <>
          {replaces && account ? (
            <p className="text-sm wrap-anywhere">
              Bank account: {accountName(account)}
            </p>
          ) : (
            <ChoiceField
              id={`${id}-account`}
              label="Bank account"
              placeholder="Choose a bank account"
              choices={accounts.map((one) => ({
                value: one.bankAccountId,
                label: accountName(one),
              }))}
              value={accountId}
              onChange={setAccountId}
              problem={problemOf(`${id}-account`)}
              autoFocus
            />
          )}
          <RadioQuestion
            id={`${id}-direction`}
            question="Which way did the money go?"
            options={DIRECTION_OPTIONS}
            value={direction}
            onChange={(value) =>
              setDirection(
                DIRECTION_OPTIONS.find((one) => one.value === value)?.value,
              )
            }
            problem={problemOf(`${id}-direction`)}
          />
          <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
            <TextField
              id={`${id}-date`}
              label="Date at the bank"
              value={day}
              onChange={setDay}
              problem={problemOf(`${id}-date`)}
              type="date"
              autoFocus={replaces !== null}
            />
            <TextField
              id={`${id}-amount`}
              label={
                account
                  ? `Amount in ${account.currency.toUpperCase()}`
                  : "Amount"
              }
              value={amount}
              onChange={setAmount}
              problem={problemOf(`${id}-amount`)}
              inputMode="decimal"
            />
          </div>
        </>
      )}
    >
      {children}
    </ChangeForm>
  );
}

export function WithdrawStatementForm({
  legalEntityId,
  statement,
  sending,
  onCancel,
  children,
}: {
  legalEntityId: string;
  statement: BankStatement;
  sending: Sending<BankChange>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const dayName = useDayName();

  return (
    <ChangeForm
      id={id}
      title={`Withdraw the statement of ${dayName(statement.firstDate)} to ${dayName(statement.lastDate)}`}
      description="Rows that only this statement holds stop counting. Rows that another statement holds too stay, and a row it changed goes back to what it said before. Nothing is deleted."
      reasonLabel="Why are you withdrawing it?"
      submitLabel="Withdraw statement"
      pendingLabel="Withdrawing…"
      destructive
      sending={sending}
      problems={[]}
      changeOf={(reason): BankChange => ({
        kind: "withdraw_statement",
        body: { legalEntityId, statementId: statement.statementId, reason },
      })}
      onCancel={onCancel}
    >
      {children}
    </ChangeForm>
  );
}

export function WithdrawConfirmationForm({
  legalEntityId,
  observation,
  sending,
  onCancel,
  children,
}: {
  legalEntityId: string;
  observation: BankObservation;
  sending: Sending<BankChange>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const dayName = useDayName();

  return (
    <ChangeForm
      id={id}
      title={`Withdraw the confirmation of ${dayName(observation.bankDate)}, ${DIRECTIONS[observation.direction].toLowerCase()} ${bankAmount(observation.amountMinor, observation.currency)}`}
      description="It stops counting, and stays under earlier rows with your reason."
      reasonLabel="Why are you withdrawing it?"
      submitLabel="Withdraw confirmation"
      pendingLabel="Withdrawing…"
      destructive
      sending={sending}
      problems={[]}
      changeOf={(reason): BankChange => ({
        kind: "withdraw_confirmation",
        body: {
          legalEntityId,
          observationId: observation.observationId,
          reason,
        },
      })}
      onCancel={onCancel}
    >
      {children}
    </ChangeForm>
  );
}
