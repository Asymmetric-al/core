"use client";

import { DECISION_NOTE_LIMIT } from "@asym/api/field-accounts/expenses/claim-answer";
import { formatMoney } from "@asym/api/money";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject, SubmitEvent } from "react";

import { useSingleFlight } from "../../contributions/single-flight";
import { ProblemSummary } from "../problem-summary";
import {
  CardPaymentFields,
  blankCardPayment,
  cardPaymentOf,
} from "./card-payment-fields";
import {
  SUBMITTED_EXPENSES_QUERY_KEY,
  decideExpense,
} from "./submitted-expenses-api";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import type { CardPaymentProblem } from "./card-payment-fields";
import type { ExpenseDecisionChange } from "./submitted-expenses-api";
import type {
  ExpenseDecided,
  SubmittedExpense,
} from "@asym/api/field-accounts/expenses/claim-answer";

type Choice = ExpenseDecided["disposition"] | "card";

const CHOICES: readonly Choice[] = [
  "approved",
  "needs_information",
  "rejected",
  "card",
];

const BUTTONS: Record<Choice, string> = {
  approved: "Approve",
  needs_information: "Ask for information",
  rejected: "Decline",
  card: "Paid by our card",
};

const confirmFor = (choice: Choice) =>
  choice === "card" ? "Record it" : BUTTONS[choice];

const NOTES = {
  needs_information: {
    label: "What do you need to know?",
    missing: "Write what you need to know.",
  },
  rejected: {
    label: "Why do you decline it?",
    missing: "Write why you decline it.",
  },
};

const doneFor = (
  disposition: ExpenseDecided["disposition"],
  { merchant }: SubmittedExpense,
) =>
  ({
    approved: `Approved: ${merchant}.`,
    needs_information: `Asked about ${merchant}. They can answer and send it again.`,
    rejected: `Declined: ${merchant}. They can read why.`,
  })[disposition];

function recordedFor(
  disposition: ExpenseDecided["disposition"],
  paidMinor: number,
  { amountMinor, claimant, currency, merchant }: SubmittedExpense,
) {
  const paid = `Recorded: our card paid ${formatMoney(paidMinor, currency, "en-US")} for ${merchant}.`;

  if (paidMinor === amountMinor) {
    return `${paid} Nothing is owed for it.`;
  }

  return disposition === "needs_information"
    ? `${paid} ${claimant} can send the rest.`
    : `${paid} ${claimant} can’t answer now, so the expense is declined.`;
}

function useDecision(
  onSaved: (
    disposition: ExpenseDecided["disposition"],
    change: ExpenseDecisionChange,
  ) => void,
) {
  const queryClient = useQueryClient();
  const flight = useSingleFlight();

  const unanswered = useRef<{ content: string; commandId: string } | null>(
    null,
  );

  const { mutate, reset, error, isPending } = useMutation({
    mutationFn: (change: ExpenseDecisionChange) => {
      const content = JSON.stringify(change);

      const command =
        unanswered.current?.content === content
          ? unanswered.current
          : { content, commandId: crypto.randomUUID() };

      unanswered.current = command;

      return decideExpense({ ...change, commandId: command.commandId });
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: SUBMITTED_EXPENSES_QUERY_KEY }),
    onSuccess: ({ disposition }, change) => onSaved(disposition, change),
    onError: (failure) => {
      if (!isUnknownOutcome(failure)) {
        unanswered.current = null;
      }
    },
  });

  return {
    error,
    isPending,
    reset,
    send: (change: ExpenseDecisionChange) =>
      flight.start(() => mutate(change, { onSettled: flight.settle })),
  };
}

function wordsFor(
  choice: Choice,
  { claimant, legalEntityName }: SubmittedExpense,
  amount: string,
) {
  if (choice === "approved") {
    return {
      title: `Approve ${amount} for ${claimant}?`,
      description: `${legalEntityName} then owes ${claimant} ${amount}. You can’t take this back here. No money moves, and no support balance changes.`,
    };
  }

  if (choice === "card") {
    return {
      title: `How much of ${amount} did our card pay?`,
      description: `${legalEntityName} then never owes ${claimant} that part. If some is left, they’re asked to send only what they paid.`,
    };
  }

  return choice === "rejected"
    ? {
        title: `Decline ${amount} for ${claimant}?`,
        description: `${claimant} can send it again only after changing it.`,
      }
    : {
        title: `Ask ${claimant} about ${amount}`,
        description: `${claimant} answers by changing the expense and sending it again.`,
      };
}

function SaysNow({ children }: { children: ReactNode }) {
  const here = useRef<HTMLDivElement>(null);

  useEffect(() => here.current?.focus(), []);

  return (
    <div
      ref={here}
      role="group"
      aria-label="What it says now"
      tabIndex={-1}
      className="flex flex-col gap-1 text-sm outline-none"
    >
      {children}
    </div>
  );
}

export function ExpenseDecisionButtons({
  expense,
  canDecide,
  reviewHold,
  now,
  amount,
  describedBy,
  item,
  onDecided,
}: {
  expense: SubmittedExpense;
  canDecide: boolean;
  reviewHold: string | null;
  now: ReactNode;
  amount: string;
  describedBy: string;
  item: RefObject<HTMLElement | null>;
  onDecided: (words: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<Choice>("approved");
  const [shown, setShown] = useState({ expense, amount });
  const [notes, setNotes] = useState({ needs_information: "", rejected: "" });
  const [card, setCard] = useState(() => blankCardPayment(expense));

  const [problem, setProblem] = useState<"note" | CardPaymentProblem | null>(
    null,
  );

  const field = useRef<HTMLTextAreaElement>(null);
  const amountField = useRef<HTMLInputElement>(null);
  const postedBox = useRef<HTMLElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const ended = useRef(false);

  const decision = useDecision((saved, change) => {
    ended.current = true;
    setOpen(false);
    onDecided(
      "paidBy" in change
        ? recordedFor(saved, change.amountMinor, shown.expense)
        : doneFor(saved, shown.expense),
    );
  });

  const { title, description } = wordsFor(choice, shown.expense, shown.amount);
  const isSame = shown.expense.submissionId === expense.submissionId;
  const isLive = canDecide && isSame;

  const { error } = decision;

  const refusal =
    error && !isUnknownOutcome(error) ? <p>{error.message}</p> : null;

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!isLive) {
      return;
    }

    const { submissionId } = shown.expense;

    if (choice === "approved") {
      decision.send({ submissionId, disposition: choice });

      return;
    }

    if (choice === "card") {
      const payment = cardPaymentOf(card, shown.expense);

      if (payment.problem !== null) {
        setProblem(payment.problem);
        (payment.problem === "amount"
          ? amountField
          : postedBox
        ).current?.focus();

        return;
      }

      const { claimId, version, currency } = shown.expense;

      decision.send({
        submissionId,
        claimId,
        version,
        paidBy: "organization_card",
        status: "posted",
        currency,
        amountMinor: payment.amountMinor,
      });

      return;
    }

    const text = notes[choice].trim().replaceAll(/\s+/gu, " ");

    if (text === "") {
      setProblem("note");
      field.current?.focus();

      return;
    }

    decision.send({ submissionId, disposition: choice, note: text });
  };

  if (!canDecide && !open) {
    return null;
  }

  return (
    <>
      {canDecide ? (
        <div className="flex flex-wrap gap-2 pt-2">
          {CHOICES.map((one) => (
            <Button
              key={one}
              ref={one === choice ? opener : null}
              type="button"
              size="sm"
              variant={one === "approved" ? "default" : "outline"}
              aria-describedby={describedBy}
              disabled={decision.isPending}
              onClick={() => {
                ended.current = false;
                decision.reset();
                setChoice(one);
                setShown({ expense, amount });
                setProblem(null);

                if (card.submissionId !== expense.submissionId) {
                  setCard(blankCardPayment(expense));
                }

                setOpen(true);
              }}
            >
              {BUTTONS[one]}
            </Button>
          ))}
        </div>
      ) : null}
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!decision.isPending) {
            setOpen(next);
          }
        }}
      >
        <AlertDialogContent
          scrollable
          finalFocus={() =>
            isLive && !ended.current ? opener.current : item.current
          }
        >
          <form noValidate onSubmit={submit} className="grid gap-4">
            <AlertDialogHeader>
              <AlertDialogTitle>
                <span className="wrap-anywhere">
                  {reviewHold ? "Review expense" : title}
                </span>
              </AlertDialogTitle>
              <AlertDialogDescription>
                <span className="wrap-anywhere">
                  {reviewHold ??
                    (isLive
                      ? description
                      : "You can’t decide about this version any more.")}
                </span>
              </AlertDialogDescription>
            </AlertDialogHeader>
            {isLive || reviewHold ? (
              <ProblemSummary failure={error} />
            ) : (
              <SaysNow key={refusal ? "refused" : "read"}>
                {refusal}
                {isSame ? (
                  now
                ) : (
                  <p>
                    {expense.claimant} changed this expense and sent it again.
                    Close this, then look at the new version.
                  </p>
                )}
              </SaysNow>
            )}
            {choice === "card" ? (
              <CardPaymentFields
                expense={shown.expense}
                claimed={shown.amount}
                value={card}
                problem={problem === "note" ? null : problem}
                isReadOnly={decision.isPending || !isLive}
                isLive={isLive}
                amountField={amountField}
                postedBox={postedBox}
                onChange={(next) => {
                  setCard(next);
                  setProblem(null);
                }}
              />
            ) : null}
            {choice === "needs_information" || choice === "rejected" ? (
              <LabeledField
                label={NOTES[choice].label}
                description={`${shown.expense.claimant} reads this.`}
                error={problem === "note" ? NOTES[choice].missing : undefined}
              >
                <Textarea
                  ref={field}
                  value={notes[choice]}
                  maxLength={DECISION_NOTE_LIMIT}
                  readOnly={decision.isPending || !isLive}
                  onChange={({ target }) => {
                    setNotes({ ...notes, [choice]: target.value });
                    setProblem(null);
                  }}
                />
              </LabeledField>
            ) : null}
            <AlertDialogFooter>
              <AlertDialogCancel type="button" disabled={decision.isPending}>
                {isLive ? "Cancel" : "Close"}
              </AlertDialogCancel>
              {isLive ? (
                <Button
                  type="submit"
                  disabled={decision.isPending}
                  focusableWhenDisabled
                >
                  {decision.isPending ? "Saving…" : confirmFor(choice)}
                </Button>
              ) : null}
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
