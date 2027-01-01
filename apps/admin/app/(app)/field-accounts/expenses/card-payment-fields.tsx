"use client";

import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Field,
  FieldContent,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { useId } from "react";
import type { RefObject } from "react";

import { minorOf } from "../reimbursements/reimbursement-words";

import type { SubmittedExpense } from "@asym/api/field-accounts/expenses/claim-answer";

export type CardPayment = {
  submissionId: string;
  amount: string;
  isPosted: boolean;
};

export type CardPaymentProblem = "amount" | "posted";

export const blankCardPayment = ({
  submissionId,
}: SubmittedExpense): CardPayment => ({
  submissionId,
  amount: "",
  isPosted: false,
});

export function cardPaymentOf(
  { amount, isPosted }: CardPayment,
  { currency, amountMinor }: SubmittedExpense,
): { problem: CardPaymentProblem } | { problem: null; amountMinor: number } {
  const paid = minorOf(amount, currency);

  if (paid === null || paid > amountMinor) {
    return { problem: "amount" };
  }

  return isPosted
    ? { problem: null, amountMinor: paid }
    : { problem: "posted" };
}

export function CardPaymentFields({
  expense,
  claimed,
  value,
  problem,
  isReadOnly,
  isLive,
  amountField,
  postedBox,
  onChange,
}: {
  expense: SubmittedExpense;
  claimed: string;
  value: CardPayment;
  problem: CardPaymentProblem | null;
  isReadOnly: boolean;
  isLive: boolean;
  amountField: RefObject<HTMLInputElement | null>;
  postedBox: RefObject<HTMLElement | null>;
  onChange: (value: CardPayment) => void;
}) {
  const id = useId();

  const isFurther = (expense.cardLimitMinor ?? null) !== null;

  return (
    <>
      <LabeledField
        label={`Amount our card paid, in ${expense.currency.toUpperCase()}`}
        description={
          isLive && isFurther
            ? "Enter only a further part. What was recorded before is already taken off."
            : undefined
        }
        error={
          problem === "amount" && isLive
            ? `Enter what our card paid, up to ${claimed}, without a currency sign.`
            : undefined
        }
      >
        <Input
          ref={amountField}
          inputMode="decimal"
          autoComplete="off"
          value={value.amount}
          readOnly={isReadOnly}
          onChange={({ target }) =>
            onChange({ ...value, amount: target.value })
          }
        />
      </LabeledField>
      <Field orientation="horizontal" data-invalid={problem === "posted"}>
        <Checkbox
          ref={postedBox}
          id={`${id}-posted`}
          expandTouchTarget
          checked={value.isPosted}
          readOnly={isReadOnly}
          aria-invalid={problem === "posted"}
          aria-describedby={
            problem === "posted" ? `${id}-posted-problem` : undefined
          }
          onCheckedChange={(isPosted) => onChange({ ...value, isPosted })}
        />
        <FieldContent>
          <FieldLabel htmlFor={`${id}-posted`}>
            I checked that the card payment is posted, not only pending
          </FieldLabel>
          {problem === "posted" ? (
            <FieldError id={`${id}-posted-problem`}>
              Tick this once it’s posted. A pending payment can still change.
            </FieldError>
          ) : null}
        </FieldContent>
      </Field>
    </>
  );
}
