"use client";

import type {
  DueRelease,
  Restriction,
} from "@asym/api/admin/accounting/restrictions-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertCircle } from "lucide-react";

import { inDollars } from "./amounts";
import { Day, useDayName } from "./moment";
import { canRelease, dueWords, endWords } from "./restrictions-words";

const dueId = ({ entryId, ordinal }: DueRelease) =>
  entryId === null ? "date" : `${entryId}/${ordinal}`;

function Missing({
  restriction: {
    fundName,
    restricted,
    endsBy,
    endsOn,
    restrictionKey,
    heldCents,
  },
  today,
}: {
  restriction: Restriction;
  today: string;
}) {
  if (heldCents <= 0) {
    return null;
  }

  if (fundName === null) {
    return (
      <p>
        This fund is a missionary’s, and an entry in it can’t be posted by hand
        yet, so nothing can be released here.
      </p>
    );
  }

  if (!restricted) {
    return (
      <p>
        Your organization decided later that these terms don’t restrict a gift.
        This money came in under the earlier decision. Asym can’t move it to
        money without a restriction yet.
      </p>
    );
  }

  if (endsBy === null) {
    return (
      <p>
        {restrictionKey.startsWith("opening:")
          ? "Your opening doesn’t say how it ends, so nothing can be released."
          : "Nobody has decided how it ends, so nothing can be released. Decide that under Donor terms."}
      </p>
    );
  }

  if (endsBy === "placed_in_service") {
    return (
      <p>
        Asym doesn’t know yet when an asset is placed in service. Release it
        here once it is.
      </p>
    );
  }

  return endsOn !== null && endsOn >= today ? (
    <p>
      Nothing can be released before its last day, <Day on={endsOn} />, has
      passed.
    </p>
  ) : null;
}

function DueList({
  restriction: { due, dueCount, dueCents, fundName },
  name,
  onSetAside,
}: {
  restriction: Restriction;
  name: string;
  onSetAside: ((due: DueRelease) => void) | null;
}) {
  const dayName = useDayName();
  const rest = dueCount - due.length;

  const title = fundName === null ? "Would qualify" : "Can be released now";

  return (
    <div className="flex flex-col gap-1">
      <p className="font-medium">
        {title}: {inDollars(dueCents)}
      </p>
      <ul
        aria-label={`${title} from ${name}`}
        className="flex flex-col divide-y divide-border"
      >
        {due.map((one) => {
          const what =
            one.entryId === null
              ? "Its last day has passed"
              : dueWords(one, dayName);

          return (
            <li
              key={dueId(one)}
              className="flex min-h-10 flex-wrap items-center gap-x-4 gap-y-1 py-1"
            >
              <span className="min-w-0 flex-1 basis-40 wrap-anywhere">
                {what}
              </span>
              <span className="tabular-nums">{inDollars(one.amountCents)}</span>
              {onSetAside ? (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Set aside ${what}, ${inDollars(one.amountCents)}`}
                  onClick={() => onSetAside(one)}
                >
                  Set aside
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {rest > 0 ? (
        <p className="text-muted-foreground">
          And {rest.toLocaleString("en-US")} more. They show here once these are
          released.
        </p>
      ) : null}
    </div>
  );
}

export function RestrictionItem({
  restriction,
  name,
  fundName,
  kind,
  words,
  today,
  canManage,
  waitsId,
  onRelease,
  onMove,
  onSetAside,
}: {
  restriction: Restriction;
  name: string;
  fundName: string;
  kind: string;
  words: string | null;
  today: string;
  canManage: boolean;
  waitsId: string | null;
  onRelease: () => void;
  onMove: (() => void) | null;
  onSetAside: (due: DueRelease) => void;
}) {
  const dayName = useDayName();

  const {
    purpose,
    endsBy,
    endsOn,
    heldCents,
    lowestCents,
    dueCount,
    waitsForRuleCents,
  } = restriction;

  const text = purpose ?? words;

  return (
    <li
      aria-label={name}
      className="flex flex-col gap-3 rounded-lg border p-4 text-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
          <h3 className="text-base font-medium wrap-anywhere">{fundName}</h3>
          <p className="text-muted-foreground">{kind}</p>
        </div>
        <p className="text-base font-medium tabular-nums">
          <span className="sr-only">Holds </span>
          {inDollars(heldCents)}
        </p>
      </div>
      {text ? (
        <blockquote
          dir="auto"
          className="border-s-2 ps-3 wrap-anywhere whitespace-pre-wrap"
        >
          {text}
        </blockquote>
      ) : null}
      <p className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">How it ends:</span>
        {endWords(restriction, endsOn && dayName(endsOn))}
        {endsBy === null ? <Badge variant="outline">To decide</Badge> : null}
      </p>
      <Missing restriction={restriction} today={today} />
      {lowestCents < 0 ? (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>Short by {inDollars(-lowestCents)}</AlertTitle>
          <AlertDescription>
            A gift was taken back after its money was released.{" "}
            {restriction.fundName === null
              ? "This fund is a missionary’s, so this can’t be put right here yet."
              : "Reverse a release that it no longer covers, or ask your accountant."}
          </AlertDescription>
        </Alert>
      ) : null}
      {waitsForRuleCents > 0 ? (
        <p>
          Up to {inDollars(waitsForRuleCents)} more was spent before this money
          came in. Whether that can release it is a rule your organization
          hasn’t decided: “Expenses before the gift”.
        </p>
      ) : null}
      {dueCount > 0 ? (
        <DueList
          restriction={restriction}
          name={name}
          onSetAside={canManage ? onSetAside : null}
        />
      ) : null}
      {canManage ? (
        <div className="flex flex-wrap gap-2 empty:hidden">
          {canRelease(restriction, today) ? (
            <Button
              variant={dueCount > 0 ? "default" : "outline"}
              size="sm"
              disabled={waitsId !== null}
              focusableWhenDisabled
              aria-describedby={waitsId ?? undefined}
              aria-label={`Release from ${name}`}
              onClick={onRelease}
            >
              Release
            </Button>
          ) : null}
          {onMove ? (
            <Button
              variant="outline"
              size="sm"
              disabled={waitsId !== null}
              focusableWhenDisabled
              aria-describedby={waitsId ?? undefined}
              aria-label={`Move to another fund from ${name}`}
              onClick={onMove}
            >
              Move to another fund
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
