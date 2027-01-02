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
import { contents, cycleName, followUps, scopeName } from "./cycle-words";
import { SUPPORT_CYCLES_QUERY_KEY, closeCycle } from "./cycles-api";

import type { Reviewed } from "./cycles-api";
import type {
  SupportCycleClosed,
  SupportCycleReview,
  SupportCycleScope,
} from "@asym/api/field-accounts/cycles/answer";

type Asked = {
  scope: SupportCycleScope;
  review: SupportCycleReview;
  reviewedSha256: string;
};

export type AskToClose = (asked: Asked, opener: HTMLButtonElement) => void;

export const CLOSE_TITLES = {
  refused: "It wasn’t closed",
  unknown: "It may have been closed",
};

function Consequences({ scope, review }: Asked) {
  const dayName = useDayName();
  const { startsOn, through, advisories, assessment } = review;

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>
          Close {cycleName(review.number).toLowerCase()}?
        </AlertDialogTitle>
        <AlertDialogDescription>
          <span className="wrap-anywhere">
            {scopeName(scope)}, {dayName(startsOn)} to {dayName(through)}. It
            has {contents(review)}.
            {advisories.length > 0
              ? ` There’s still ${followUps(advisories.length)}. You can close first and do that later.`
              : null}
          </span>
        </AlertDialogDescription>
      </AlertDialogHeader>
      <ul className="flex list-disc flex-col gap-2 pl-5 text-sm">
        <li>
          This locks the figures of every account for this period
          {assessment ? ", the monthly assessment" : null} and the list of items
          behind them. You can’t open the cycle again. What comes in later goes
          into a later cycle.
        </li>
        <li>
          It changes no support balance. It doesn’t close QuickBooks, Xero or
          your books, run payroll, pay a bill or prove a payment.
        </li>
      </ul>
    </>
  );
}

export function useCloseDialog({
  notice,
  problem,
  onAsk,
  onClosed,
  onRefused,
}: {
  notice: RefObject<HTMLElement | null>;
  problem: RefObject<HTMLElement | null>;
  onAsk: () => void;
  onClosed: (words: string, reviewedSha256: string) => void;
  onRefused: (failure: Error) => void;
}) {
  const dayName = useDayName();
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState<Asked | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const goTo = useRef<RefObject<HTMLElement | null> | null>(null);

  const { error, isPending, reset, send } = useSavingOnce<
    Reviewed,
    SupportCycleClosed
  >(closeCycle, SUPPORT_CYCLES_QUERY_KEY);

  const ask: AskToClose = (next, button) => {
    opener.current = button;
    goTo.current = null;
    reset();
    onAsk();
    setAsked(next);
    setOpen(true);
  };

  const close = ({ scope, review, reviewedSha256 }: Asked) =>
    send(
      {
        legalEntityId: scope.legalEntityId,
        currency: scope.currency,
        number: review.number,
        reviewedSha256,
      },
      {
        onSaved: ({ outcome, number, through }) => {
          goTo.current = notice;
          setOpen(false);
          onClosed(
            outcome === "already_closed"
              ? `${cycleName(number)} was closed before. Nothing changed now.`
              : `${cycleName(number)} is closed. Its figures through ${dayName(through)} are locked.`,
            reviewedSha256,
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
    : "Close support cycle";

  return {
    ask,
    isClosing: isPending,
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
                titles={CLOSE_TITLES}
              />
              <AlertDialogFooter>
                <AlertDialogCancel disabled={isPending}>
                  Cancel
                </AlertDialogCancel>
                <Button
                  disabled={isPending}
                  focusableWhenDisabled
                  onClick={() => close(asked)}
                >
                  {isPending ? "Closing…" : sendLabel}
                </Button>
              </AlertDialogFooter>
            </>
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
    ),
  };
}
