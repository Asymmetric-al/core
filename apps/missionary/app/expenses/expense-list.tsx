"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useId, useRef, useState } from "react";

import { Day, ExpenseState, isAboveCardLimit } from "./expense-details";
import { useMoney } from "./expense-money";

import type { OwnExpense } from "@asym/api/field-accounts/expenses/claim-answer";

type Choose = (expense: OwnExpense) => void;

function PutAway({
  describedBy,
  isPending,
  onPutAway,
  version,
}: {
  describedBy: string;
  isPending: boolean;
  onPutAway: () => void;
  version: number;
}) {
  const confirmed = useRef(false);
  const [openedVersion, setOpenedVersion] = useState(version);
  const keep = useRef<HTMLButtonElement>(null);
  const changed = version !== openedVersion;

  useEffect(() => {
    if (changed) {
      keep.current?.focus();
    }
  }, [changed]);

  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (open) {
          confirmed.current = false;
          setOpenedVersion(version);
        }
      }}
    >
      <AlertDialogTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isPending}
            aria-describedby={describedBy}
          >
            Put away
          </Button>
        }
      />
      <AlertDialogContent finalFocus={() => !confirmed.current}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {changed ? "This expense changed" : "Put this expense away?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {changed ? (
              <span role="alert">
                Check the updated expense before putting it away.
              </span>
            ) : (
              "It leaves your list and can’t be sent any more. You can’t bring it back, but you can write it down again."
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={keep}>Keep it</AlertDialogCancel>
          {changed ? null : (
            <AlertDialogAction
              onClick={() => {
                confirmed.current = true;
                onPutAway();
              }}
            >
              Put away
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function Expense({
  expense,
  canWrite,
  isPending,
  onCheck,
  onChange,
  onPutAway,
}: {
  expense: OwnExpense;
  canWrite: boolean;
  isPending: boolean;
  onCheck: Choose;
  onChange: Choose;
  onPutAway: Choose;
}) {
  const id = useId();
  const money = useMoney();
  const isSent = expense.sent?.version === expense.version;

  const mayWrite =
    canWrite &&
    expense.cardLimitMinor !== 0 &&
    expense.sent?.decision?.disposition !== "approved";

  const maySend =
    mayWrite && !isSent && expense.dayIsCovered && !isAboveCardLimit(expense);

  return (
    <li
      aria-labelledby={id}
      className="flex flex-col gap-3 rounded-lg border p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <h3 id={id} dir="auto" className="min-w-0 font-medium wrap-anywhere">
          {expense.merchant}
        </h3>
        <p className="font-medium tabular-nums wrap-anywhere">
          {expense.sent && !isSent ? "Unsent " : null}
          {isSent && expense.sent?.previousSubmission ? "Resubmitted " : null}
          {money(expense)}
        </p>
      </div>
      <div className="flex flex-col gap-1 text-sm">
        <p dir="auto" className="wrap-anywhere">
          {expense.businessPurpose}
        </p>
        <p className="text-muted-foreground">
          <Day value={expense.incurredOn} />
        </p>
        <p>
          <ExpenseState expense={expense} canWrite={canWrite} />
        </p>
      </div>
      {mayWrite || expense.sent === null ? (
        <div className="flex flex-wrap gap-2">
          {maySend ? (
            <Button
              type="button"
              size="sm"
              disabled={isPending}
              aria-describedby={id}
              onClick={() => onCheck(expense)}
            >
              Check and send
            </Button>
          ) : null}
          {mayWrite ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isPending}
              aria-describedby={id}
              onClick={() => onChange(expense)}
            >
              Change
            </Button>
          ) : null}
          {expense.sent === null ? (
            <PutAway
              describedBy={id}
              isPending={isPending}
              onPutAway={() => onPutAway(expense)}
              version={expense.version}
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function ExpenseList({
  expenses,
  openAssignments,
  ...actions
}: {
  expenses: readonly OwnExpense[];
  openAssignments: ReadonlySet<string>;
  isPending: boolean;
  onCheck: Choose;
  onChange: Choose;
  onPutAway: Choose;
}) {
  if (expenses.length === 0) {
    return (
      <p className="text-muted-foreground">
        You haven’t written down an expense yet.
      </p>
    );
  }

  return (
    <ul aria-label="Your expenses" className="flex max-w-2xl flex-col gap-3">
      {expenses.map((expense) => (
        <Expense
          key={expense.claimId}
          expense={expense}
          canWrite={openAssignments.has(expense.supportAssignmentId)}
          {...actions}
        />
      ))}
    </ul>
  );
}
