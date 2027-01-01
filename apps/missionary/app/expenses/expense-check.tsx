"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { useId } from "react";
import type { ReactNode } from "react";

import {
  CardLimit,
  Day,
  SUBMISSION_UNAVAILABLE,
  isAboveCardLimit,
} from "./expense-details";
import { useMoney } from "./expense-money";
import { Landing } from "./landing";

import type { OwnExpense } from "@asym/api/field-accounts/expenses/claim-answer";

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-sm text-muted-foreground">{term}</dt>
      <dd dir="auto" className="wrap-anywhere">
        {children}
      </dd>
    </div>
  );
}

export function ExpenseCheck({
  expense,
  isPending,
  isSending,
  onSend,
  onChange,
  onLeave,
}: {
  expense: OwnExpense;
  isPending: boolean;
  isSending: boolean;
  onSend: () => void;
  onChange: () => void;
  onLeave: () => void;
}) {
  const id = useId();
  const money = useMoney();
  const { sent } = expense;
  const isAboveLimit = isAboveCardLimit(expense);

  const correctionNotice =
    sent?.sentAt === null
      ? SUBMISSION_UNAVAILABLE
      : "Your changes are saved. Your finance team still sees the last version you sent.";

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex max-w-xl flex-col gap-6"
    >
      <div className="flex flex-col gap-1">
        <Landing id={`${id}-title`}>Check it, then send it</Landing>
        <p className="text-sm text-muted-foreground">
          {sent
            ? correctionNotice
            : "It’s saved, but your finance team doesn’t see it until you send it."}
        </p>
      </div>
      <dl className="flex flex-col gap-4">
        <Fact term={sent ? "Amount to send" : "Amount"}>
          <span className="text-xl font-semibold tabular-nums">
            {money(expense)}
          </span>
        </Fact>
        {sent?.amountMinor !== undefined && sent.amountMinor !== null ? (
          <Fact term="Last amount sent">
            <span className="tabular-nums">{money(sent)}</span>
          </Fact>
        ) : null}
        <Fact term="Day you paid">
          <Day value={expense.incurredOn} />
        </Fact>
        <Fact term="Who you paid">{expense.merchant}</Fact>
        <Fact term="What it was for">{expense.businessPurpose}</Fact>
        <Fact term="Your work">
          {expense.label} · {expense.legalEntityName}
        </Fact>
        <Fact term="Paid by">You paid this yourself</Fact>
      </dl>
      {expense.dayIsCovered ? null : (
        <p>
          Expenses weren’t turned on yet on this day, so this one can’t be sent
          here. Ask your finance team.
        </p>
      )}
      {isAboveLimit ? (
        <p className="tabular-nums wrap-anywhere">
          <CardLimit expense={expense} />
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        {expense.dayIsCovered && !isAboveLimit ? (
          <Button
            type="button"
            disabled={isPending}
            focusableWhenDisabled
            onClick={onSend}
          >
            {isSending ? "Sending…" : "Send"}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          disabled={isPending}
          onClick={onChange}
        >
          Change it
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={isPending}
          onClick={onLeave}
        >
          Send it later
        </Button>
      </div>
    </section>
  );
}
