"use client";

import { formatMoney } from "@asym/api/money";
import { Item, ItemContent, ItemTitle } from "@asym/ui/components/shadcn/item";
import { useId, useRef } from "react";

import { Day, Moment } from "../../_lib/moment";
import { ExpenseDecisionButtons } from "./expense-decision";

import type {
  ExpenseDecision,
  SubmittedExpense,
} from "@asym/api/field-accounts/expenses/claim-answer";

const amountIn = (currency: string, minor: number) =>
  formatMoney(minor, currency, "en-US");

const DECIDED: Record<ExpenseDecision["disposition"], string> = {
  approved: "approved this",
  needs_information: "asked for information",
  rejected: "declined this",
  excluded: "left this out",
};

const ANSWERED_BEFORE: Record<ExpenseDecision["disposition"], string> = {
  approved: "It was approved",
  needs_information: "Information was asked for",
  rejected: "It was declined",
  excluded: "It was left out",
};

type Reimbursement = NonNullable<ExpenseDecision["reimbursement"]>;

function standingOf(
  { stage, coveredMinor, overpaidMinor }: Reimbursement,
  owes: string,
  sum: (minor: number) => string,
) {
  if (stage === "recorded") {
    return `Payment recorded by finance: ${sum(coveredMinor)}.`;
  }

  if (stage === "overpaid") {
    return `Payment recorded by finance: ${sum(coveredMinor + overpaidMinor)}. That is ${sum(overpaidMinor)} more than what was owed.`;
  }

  const next = {
    ready: "Finance hasn’t handed it over yet.",
    waiting: "Finance is processing it.",
    partly_paid: `Partially paid: finance recorded ${sum(coveredMinor)}.`,
    returned: "Finance is resolving a returned payment.",
  };

  return `${owes} ${next[stage]}`;
}

function owedWords(
  { claimant, currency, legalEntityName }: SubmittedExpense,
  owedMinor: number,
  reimbursement: ExpenseDecision["reimbursement"],
) {
  const sum = (minor: number) => amountIn(currency, minor);
  const owes = `${legalEntityName} owes ${claimant} ${sum(owedMinor)}.`;

  return reimbursement ? standingOf(reimbursement, owes, sum) : owes;
}

function Decision({
  expense,
  decision,
}: {
  expense: SubmittedExpense;
  decision: ExpenseDecision;
}) {
  const { isYou, name } = expense.reviewer;

  return (
    <>
      <p className="font-medium wrap-anywhere">
        {isYou ? "You" : name} {DECIDED[decision.disposition]}{" "}
        <Moment at={decision.decidedAt} />.
      </p>
      {decision.note === null ? null : (
        <p dir="auto" className="wrap-anywhere">
          {decision.note}
        </p>
      )}
      {decision.owedMinor === null ? null : (
        <p className="wrap-anywhere">
          {owedWords(expense, decision.owedMinor, decision.reimbursement)}
        </p>
      )}
    </>
  );
}

function BeforeThis({
  currency,
  decision,
  previousDecision,
  cardLimitMinor = null,
}: SubmittedExpense) {
  return (
    <>
      {previousDecision ? (
        <>
          <p className="wrap-anywhere">
            {ANSWERED_BEFORE[previousDecision.disposition]}{" "}
            <Moment at={previousDecision.decidedAt} />.
          </p>
          {previousDecision.note === null ? null : (
            <p dir="auto" className="wrap-anywhere">
              {previousDecision.note}
            </p>
          )}
        </>
      ) : null}
      {decision === null && cardLimitMinor !== null ? (
        <p className="tabular-nums wrap-anywhere">
          Our card paid part of this before. At most{" "}
          {amountIn(currency, cardLimitMinor)} can still be approved.
        </p>
      ) : null}
    </>
  );
}

function Review({
  claimant,
  reviewer: { isYou, name, canReview },
}: SubmittedExpense) {
  if (canReview) {
    return <p>{isYou ? "You review this." : `${name} reviews this.`}</p>;
  }

  return (
    <p>
      {isYou ? "You were" : `${name} was`} asked to review this, and can’t any
      more. Ask {claimant} to change it and send it again. It then goes to the
      reviewer your team has chosen since.
    </p>
  );
}

export function SubmittedExpenseItem({
  expense,
  onDecided,
  reviewHold = null,
}: {
  expense: SubmittedExpense;
  onDecided: (words: string) => void;
  reviewHold?: string | null;
}) {
  const id = useId();
  const item = useRef<HTMLDivElement>(null);
  const amount = amountIn(expense.currency, expense.amountMinor);
  const { decision, reviewer, previousSubmission, changedSince } = expense;

  const canDecide =
    !reviewHold &&
    decision === null &&
    reviewer.isYou &&
    reviewer.canReview &&
    !changedSince;

  const now = (
    <>
      {decision ? (
        <Decision expense={expense} decision={decision} />
      ) : (
        <Review {...expense} />
      )}
      {changedSince ? (
        <p>They changed it after that, and haven’t sent the change yet.</p>
      ) : null}
    </>
  );

  return (
    <Item
      ref={item}
      variant="outline"
      size="sm"
      role="listitem"
      tabIndex={-1}
      aria-labelledby={id}
    >
      <ItemContent className="min-w-0 gap-1">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <div className="min-w-0 wrap-anywhere">
            <ItemTitle id={id}>
              <span dir="auto">{expense.merchant}</span>
            </ItemTitle>
          </div>
          {reviewHold ? null : (
            <div className="flex min-w-0 flex-col gap-1 tabular-nums wrap-anywhere">
              <p className="font-medium">
                {changedSince ? "Last submitted " : null}
                {!changedSince && expense.replacesEarlier
                  ? "Resubmitted "
                  : null}
                {amount}
              </p>
              {previousSubmission ? (
                <p className="text-muted-foreground">
                  Previously submitted{" "}
                  {amountIn(
                    previousSubmission.currency,
                    previousSubmission.amountMinor,
                  )}
                  .
                </p>
              ) : null}
            </div>
          )}
        </div>
        <p dir="auto" className="wrap-anywhere">
          {expense.businessPurpose}
        </p>
        <p className="wrap-anywhere">
          <span dir="auto">{expense.claimant}</span> paid this on{" "}
          <Day on={expense.incurredOn} />, and sent it{" "}
          <Moment at={expense.sentAt} />.
        </p>
        <p className="text-muted-foreground wrap-anywhere">
          {expense.label} · {expense.legalEntityName}
        </p>
        <p className="text-muted-foreground">
          Their working relationship isn’t recorded.
        </p>
        {expense.replacesEarlier ? (
          <p>This replaces what they sent before.</p>
        ) : null}
        {reviewHold ? null : <BeforeThis {...expense} />}
        {reviewHold ? null : now}
        <ExpenseDecisionButtons
          expense={expense}
          canDecide={canDecide}
          reviewHold={reviewHold}
          now={now}
          amount={amount}
          describedBy={id}
          item={item}
          onDecided={onDecided}
        />
      </ItemContent>
    </Item>
  );
}
