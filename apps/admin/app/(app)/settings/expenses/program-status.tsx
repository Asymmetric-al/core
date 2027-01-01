"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertCircle, CircleCheck, Info } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { Day } from "../../_lib/moment";

import type {
  ExpenseProgramSaved,
  ExpenseProgramSetup,
  ExpenseProgramVersion,
} from "@asym/api/field-accounts/expenses/program-answer";

function reviewerNameIn({ reviewers }: ExpenseProgramSetup) {
  return ({ reviewerId }: ExpenseProgramVersion) =>
    reviewers.find((person) => person.reviewerId === reviewerId)?.name ??
    "Name not set";
}

function Notice({
  title,
  variant,
  icon,
  takesFocus = true,
  children,
}: {
  title: string;
  variant: "success" | "info";
  icon: ReactNode;
  takesFocus?: boolean;
  children: ReactNode;
}) {
  const notice = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (takesFocus) {
      notice.current?.focus();
    }
  }, [takesFocus]);

  return (
    <Alert ref={notice} tabIndex={-1} role="status" variant={variant}>
      {icon}
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{children}</p>
      </AlertDescription>
    </Alert>
  );
}

export function SavedNotice({ saved }: { saved: ExpenseProgramSaved }) {
  return (
    <Notice
      title="Saved"
      variant="success"
      icon={<CircleCheck aria-hidden="true" />}
    >
      {saved.state === "on"
        ? "These settings take effect on "
        : "Expenses are off from "}
      <Day on={saved.startsOn} />.
    </Notice>
  );
}

export function ChangedSince({ takesFocus }: { takesFocus: boolean }) {
  return (
    <Notice
      title="The setup has changed since"
      variant="info"
      icon={<Info aria-hidden="true" />}
      takesFocus={takesFocus}
    >
      Somebody changed it after your request. Look at what it says now before
      you change anything.
    </Notice>
  );
}

export function NotAvailableYet() {
  return (
    <Alert role="note" variant="info">
      <Info aria-hidden="true" />
      <AlertTitle>Not available yet</AlertTitle>
      <AlertDescription>
        <p>
          Expenses can be turned on once an approved expense also lowers the
          support balance. You can read below how it will work. Nothing you
          choose here is kept.
        </p>
      </AlertDescription>
    </Alert>
  );
}

export function MissingFirst({ setup }: { setup: ExpenseProgramSetup }) {
  if (setup.timeZone !== null && setup.currency !== null) {
    return null;
  }

  return (
    <Alert role="note" variant="warning">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>Something is needed first</AlertTitle>
      <AlertDescription>
        {setup.timeZone === null ? (
          <p>
            This legal entity has no time zone yet. An administrator can choose
            one under Administration, Payment accounts.
          </p>
        ) : null}
        {setup.currency === null ? (
          <p>
            No currency is confirmed for this legal entity yet. Create its first
            support assignment under Field Accounts.
          </p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

export function ReviewerProblem({ setup }: { setup: ExpenseProgramSetup }) {
  const chosen = new Set(
    [setup.current, setup.planned].flatMap((version) =>
      version?.state === "on" ? [version.reviewerId] : [],
    ),
  );

  const problems = [...chosen].flatMap((chosenId) => {
    const reviewer = setup.reviewers.find(
      ({ reviewerId }) => reviewerId === chosenId,
    );

    if (reviewer?.problem === null) {
      return [];
    }

    const name = reviewer?.name ?? "The chosen reviewer";

    return [
      {
        id: chosenId,
        text:
          reviewer?.problem === "reviewer_could_claim"
            ? `${name} now takes part in work here themselves, so another person must review.`
            : `${name} can no longer review expenses for this legal entity.`,
      },
    ];
  });

  if (problems.length === 0) {
    return null;
  }

  return (
    <Alert role="note" variant="warning">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>Choose another reviewer</AlertTitle>
      <AlertDescription>
        {problems.map(({ id, text }) => (
          <p key={id} className="wrap-anywhere">
            {text}
          </p>
        ))}
      </AlertDescription>
    </Alert>
  );
}

export function NowText({ setup }: { setup: ExpenseProgramSetup }) {
  const nameOf = reviewerNameIn(setup);
  const { current, planned } = setup;

  return (
    <div className="flex flex-col gap-1">
      {current?.state === "on" ? (
        <>
          <p className="wrap-anywhere">
            <span className="font-medium">On.</span> {nameOf(current)} reviews.
          </p>
          <p>
            These settings began on <Day on={current.startsOn} />.
            {current.currency
              ? ` Expenses use ${current.currency.toUpperCase()}.`
              : null}
          </p>
        </>
      ) : (
        <p>
          <span className="font-medium">Off.</span> Missionaries see nothing
          about expenses.
        </p>
      )}
      {planned?.state === "on" ? (
        <p className="wrap-anywhere">
          From <Day on={planned.startsOn} />
          {current?.state === "on" ? ": " : ": on. "}
          {nameOf(planned)} reviews.
          {planned.currency
            ? ` Expenses will use ${planned.currency.toUpperCase()}.`
            : null}
        </p>
      ) : null}
    </div>
  );
}

export function ProgramStatus({
  setup,
  isPending,
  onTurnOff,
  ref,
}: {
  setup: ExpenseProgramSetup;
  isPending: boolean;
  onTurnOff: ((version: number) => void) | undefined;
  ref?: RefObject<HTMLElement | null>;
}) {
  const [turnOffVersion, setTurnOffVersion] = useState<number | null>(null);
  const newest = setup.planned ?? setup.current;

  return (
    <section
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      aria-label="Now"
      className="flex flex-col gap-4 text-sm"
    >
      <NowText setup={setup} />
      <ReviewerProblem setup={setup} />
      {newest?.state === "on" && onTurnOff ? (
        <div>
          <Button
            type="button"
            variant="outline"
            disabled={isPending}
            focusableWhenDisabled
            onClick={() => setTurnOffVersion(setup.version)}
          >
            Turn off
          </Button>
          <AlertDialog
            open={turnOffVersion !== null}
            onOpenChange={(open) => {
              if (!open) {
                setTurnOffVersion(null);
              }
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Turn off expenses?</AlertDialogTitle>
                <AlertDialogDescription>
                  They are off from today, and a later start is dropped.
                  Missionaries see nothing about expenses then. You can turn
                  them on again.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep them on</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    if (turnOffVersion !== null) {
                      onTurnOff(turnOffVersion);
                      setTurnOffVersion(null);
                    }
                  }}
                >
                  Turn off
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      ) : null}
    </section>
  );
}
