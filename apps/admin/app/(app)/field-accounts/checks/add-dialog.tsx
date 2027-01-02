"use client";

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
import { useRef, useState } from "react";
import type { RefObject } from "react";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import { useDayName } from "../../_lib/moment";
import { ProblemSummary } from "../problem-summary";
import { useSavingOnce } from "../saving";
import { ACCOUNT_CHECKS_QUERY_KEY, addMissing } from "./checks-api";
import { Balances } from "./problem-item";

import type { Addition } from "./checks-api";
import type { AskToAdd } from "./problem-item";
import type {
  IntegrityCase,
  IntegrityRepaired,
} from "@asym/api/field-accounts/checks/answer";

export const ADD_TITLES = {
  refused: "Nothing was added",
  unknown: "It may have been added",
};

function Consequences({ gift, accounts }: IntegrityCase) {
  const dayName = useDayName();

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>Add what’s missing?</AlertDialogTitle>
        <AlertDialogDescription>
          <span className="wrap-anywhere">
            This is for{" "}
            {gift ? `the gift of ${dayName(gift.givenOn)}` : "a gift"}
            {accounts ? (
              <>
                {" "}
                and the support <Balances accounts={accounts} />
              </>
            ) : null}
            .
          </span>
        </AlertDialogDescription>
      </AlertDialogHeader>
      <ul className="flex list-disc flex-col gap-2 pl-5 text-sm">
        <li>
          It’s added once, on its own day, even if Asym adds it at the same
          time.
        </li>
        <li>
          A gift makes the support balance larger, and a refund makes it
          smaller.
        </li>
        <li>It moves no money and changes no closed cycle.</li>
      </ul>
    </>
  );
}

export function useAddDialog({
  notice,
  problem,
  onAsk,
  onAdded,
  onRefused,
}: {
  notice: RefObject<HTMLElement | null>;
  problem: RefObject<HTMLElement | null>;
  onAsk: () => void;
  onAdded: (words: string) => void;
  onRefused: (failure: Error) => void;
}) {
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState<IntegrityCase | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const goTo = useRef<RefObject<HTMLElement | null> | null>(null);

  const { error, isPending, reset, send } = useSavingOnce<
    Addition,
    IntegrityRepaired
  >(addMissing, ACCOUNT_CHECKS_QUERY_KEY);

  const ask: AskToAdd = (next, button) => {
    opener.current = button;
    goTo.current = null;
    reset();
    onAsk();
    setAsked(next);
    setOpen(true);
  };

  const add = ({ id, version }: IntegrityCase) =>
    send(
      { caseId: id, expectedVersion: version },
      {
        onSaved: () => {
          goTo.current = notice;
          setOpen(false);
          onAdded(
            "What was missing is in the accounts now. The next check confirms it.",
          );
        },
        onRefused: (failure) => {
          goTo.current = problem;
          setOpen(false);
          onRefused(failure);
        },
      },
    );

  const sendLabel = isUnknownOutcome(error)
    ? "Try again"
    : "Add what’s missing";

  return {
    ask,
    dialog: (
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!isPending) {
            setOpen(next);
          }
        }}
      >
        <AlertDialogContent
          scrollable
          finalFocus={() => {
            if (goTo.current) {
              return goTo.current.current;
            }

            return opener.current?.isConnected
              ? opener.current
              : notice.current;
          }}
        >
          {asked ? (
            <>
              <Consequences {...asked} />
              <ProblemSummary
                failure={isUnknownOutcome(error) ? error : null}
                titles={ADD_TITLES}
              />
              <AlertDialogFooter>
                <AlertDialogCancel disabled={isPending}>
                  Cancel
                </AlertDialogCancel>
                <Button
                  disabled={isPending}
                  focusableWhenDisabled
                  onClick={() => add(asked)}
                >
                  {isPending ? "Adding…" : sendLabel}
                </Button>
              </AlertDialogFooter>
            </>
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
    ),
  };
}
