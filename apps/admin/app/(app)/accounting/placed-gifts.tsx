"use client";

import { PLACED_GIFTS_LIMIT } from "@asym/api/admin/accounting/placed-gifts-answer";
import type {
  PlacedFund,
  PlacedGift,
  PlacedGifts,
} from "@asym/api/admin/accounting/placed-gifts-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { AlertCircle, CircleCheck } from "lucide-react";
import { useId, useRef, useState } from "react";

import { tellApart } from "../_lib/tell-apart";
import { isNotAllowed, isStale } from "./accounting-api";
import { TickBox, focusSoon } from "./books-form";
import { NOT_ALLOWED } from "./books-words";
import { DonorTermsForm } from "./donor-terms-form";
import { nameInWords } from "./donor-terms-words";
import { OpenBadge } from "./open-badge";
import { PlacedGiftItem } from "./placed-gifts-item";
import {
  TOO_MANY,
  fundInWords,
  idOf,
  placedFormWords,
  openIn,
  tickAllInWords,
  tickedInWords,
  versionOf,
} from "./placed-gifts-words";
import { ReadingFailed } from "./reading-failed";
import { NAMELESS_FUND } from "./restrictions-words";
import {
  useDecidePlaced,
  usePlacedFunds,
  usePlacedLines,
} from "./use-placed-gifts";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

const focusOnArrival = (note: HTMLElement | null) => note?.focus();

function Refused({ error, takesFocus }: { error: Error; takesFocus: boolean }) {
  return (
    <Alert
      variant="destructive"
      ref={takesFocus ? focusOnArrival : undefined}
      tabIndex={-1}
    >
      <AlertCircle aria-hidden="true" />
      <AlertTitle>
        {isUnknownOutcome(error)
          ? "Your decision isn’t confirmed"
          : "Your decision wasn’t saved"}
      </AlertTitle>
      <AlertDescription>
        {isNotAllowed(error) ? NOT_ALLOWED : error.message}
      </AlertDescription>
    </Alert>
  );
}

const NONE: ReadonlyMap<string, number> = new Map();

function FundGifts({
  legalEntityId,
  fund,
  name,
  canDecide,
  onSaved,
}: {
  legalEntityId: string;
  fund: PlacedFund;
  name: string;
  canDecide: boolean;
  onSaved: () => void;
}) {
  const id = useId();
  const decideButton = useRef<HTMLButtonElement>(null);
  const reading = usePlacedLines(fund, true);
  const [ticked, setTicked] = useState(NONE);
  const [asked, setAsked] = useState<readonly PlacedGift[] | null>(null);

  const decide = useDecidePlaced(() => {
    setAsked(null);
    setTicked(NONE);
    onSaved();
  });

  if (asked && decide.isError && isStale(decide.error)) {
    setAsked(null);
  }

  if (!reading.read) {
    return reading.failed ? (
      <ReadingFailed
        title="These gifts couldn’t load."
        onRetry={reading.retry}
      />
    ) : (
      <div
        role="status"
        aria-label={`Loading gifts in ${nameInWords(fund, name)}`}
      >
        <Skeleton className="h-24 rounded-lg" />
      </div>
    );
  }

  const tickable = canDecide && fund.fundState !== "missionary";

  const chosen = reading.gifts.filter(
    (gift) => ticked.get(gift.termsKey) === versionOf(gift),
  );

  const undecided = reading.gifts.filter(
    ({ decisions }) => decisions.length === 0,
  );

  const atOnce = undecided.slice(0, PLACED_GIFTS_LIMIT);

  const tick = (gifts: readonly PlacedGift[], on: boolean) => {
    decide.reset();
    setTicked((current) => {
      const next = new Map(current);

      for (const gift of gifts) {
        if (on) {
          next.set(gift.termsKey, versionOf(gift));
        } else {
          next.delete(gift.termsKey);
        }
      }

      return next;
    });
  };

  const problem = decide.isError ? (
    <Refused
      key={decide.submittedAt}
      error={decide.error}
      takesFocus={asked === null}
    />
  ) : null;

  const tooMany = chosen.length > PLACED_GIFTS_LIMIT;

  return (
    <div className="flex flex-col gap-4">
      {reading.failed ? (
        <ReadingFailed
          old
          title="This may be out of date"
          onRetry={reading.retry}
        />
      ) : null}
      <ul
        aria-label={`Gifts your team placed in ${nameInWords(fund, name)}`}
        className="flex flex-col divide-y border-y"
      >
        {reading.gifts.map((gift) => (
          <PlacedGiftItem
            key={gift.termsKey}
            gift={gift}
            ticked={tickable ? chosen.includes(gift) : null}
            disabled={asked !== null}
            onTick={(on) => tick([gift], on)}
          />
        ))}
      </ul>
      {reading.more ? (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={reading.loadingMore}
          focusableWhenDisabled
          onClick={reading.loadMore}
        >
          {reading.laterFailed ? "Try again" : null}
          {!reading.laterFailed && reading.loadingMore ? "Loading…" : null}
          {!reading.laterFailed && !reading.loadingMore
            ? "Show more gifts"
            : null}
        </Button>
      ) : null}
      {asked === null ? problem : null}
      {tickable && asked === null ? (
        <div className="flex flex-col gap-3">
          {undecided.length > 1 ? (
            <TickBox
              id={`${id}-all`}
              checked={atOnce.every((gift) => chosen.includes(gift))}
              onChange={(on) => tick(atOnce, on)}
              problem={undefined}
            >
              {tickAllInWords(undecided.length, reading.gifts.length)}
            </TickBox>
          ) : null}
          <p id={`${id}-ticked`} role="status" className="text-sm">
            {tooMany ? TOO_MANY : tickedInWords(chosen)}
          </p>
          <Button
            ref={decideButton}
            type="button"
            className="self-start"
            disabled={chosen.length === 0 || tooMany}
            focusableWhenDisabled
            aria-describedby={`${id}-ticked`}
            onClick={() => {
              decide.reset();
              setAsked(chosen);
            }}
          >
            {chosen.length > 0 &&
            chosen.every(({ decisions }) => decisions.length > 0)
              ? "Change decision"
              : "Decide"}
          </Button>
        </div>
      ) : null}
      {asked ? (
        <DonorTermsForm
          words={placedFormWords(fund, name, asked.length)}
          inForce={asked.flatMap(({ decisions }) => decisions.slice(0, 1))}
          pending={decide.isPending}
          onDecide={(choices, reason) =>
            decide.mutate({
              legalEntityId,
              fundId: fund.fundId,
              lines: asked.map((gift) => ({
                termsKey: gift.termsKey,
                expectedVersion: versionOf(gift),
              })),
              ...choices,
              reason,
            })
          }
          onCancel={() => {
            decide.reset();
            setAsked(null);
            focusSoon(decideButton);
          }}
        >
          {problem}
        </DonorTermsForm>
      ) : null}
    </div>
  );
}

function FundItem({
  legalEntityId,
  fund,
  name,
  canDecide,
}: {
  legalEntityId: string;
  fund: PlacedFund;
  name: string;
  canDecide: boolean;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [shown, setShown] = useState(false);
  const [saved, setSaved] = useState(false);
  const title = nameInWords(fund, name);

  return (
    <li className="flex flex-col gap-4 rounded-lg border p-4 text-sm">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h4
            ref={heading}
            tabIndex={-1}
            className="min-w-0 text-base font-medium outline-none wrap-anywhere"
          >
            {title}
          </h4>
          {fund.towardMissionaries ? (
            <Badge variant="outline">Toward missionaries</Badge>
          ) : null}
          {fund.fundState === "closed" ? (
            <Badge variant="outline">Closed fund</Badge>
          ) : null}
        </div>
        <p>{fundInWords(fund)}</p>
        {fund.fundState === "missionary" ? (
          <p>
            This fund is a missionary’s now, so its name isn’t shown here, and
            nothing more can be decided.
          </p>
        ) : null}
      </div>
      {saved ? (
        <Alert role="status">
          <CircleCheck aria-hidden="true" />
          <AlertTitle>Your decision is saved</AlertTitle>
        </Alert>
      ) : null}
      <Button
        type="button"
        variant="outline"
        className="self-start"
        aria-expanded={shown}
        aria-controls={`${id}-gifts`}
        aria-label={`${shown ? "Hide" : "Show"} the gifts in ${title}`}
        onClick={() => {
          setSaved(false);
          setShown(!shown);
        }}
      >
        {shown ? "Hide the gifts" : "Show the gifts"}
      </Button>
      <div id={`${id}-gifts`} hidden={!shown}>
        {shown ? (
          <FundGifts
            legalEntityId={legalEntityId}
            fund={fund}
            name={name}
            canDecide={canDecide}
            onSaved={() => {
              setSaved(true);
              heading.current?.focus();
            }}
          />
        ) : null}
      </div>
    </li>
  );
}

function Funds({
  found: { legalEntityId, funds },
  canDecide,
}: {
  found: PlacedGifts;
  canDecide: boolean;
}) {
  const headingId = useId();

  const names = tellApart(
    [...new Map(funds.map((fund) => [fund.fundId, fund])).values()].map(
      ({ fundId, fundName }) => ({
        id: fundId,
        name: fundName ?? NAMELESS_FUND,
      }),
    ),
  );

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={headingId} className="text-sm font-medium">
          Gifts your team placed
        </h3>
        <OpenBadge open={openIn(funds)} done="All of these decided" />
      </div>
      <p className="text-sm text-muted-foreground">
        Your team decided where these gifts go, or Asym can’t tell what the
        donor accepted for them. So nothing the donor accepted describes this
        money, and Asym suggests no answer. Decide with your accountant: did the
        donor ask for this, or did your organization place it? Each gift has a
        mark in parentheses. Restrictions and transfers show the same mark.
      </p>
      {canDecide ? null : (
        <p className="text-sm text-muted-foreground">
          Finance staff and administrators of this organization can decide this.
        </p>
      )}
      <ul aria-labelledby={headingId} className="flex flex-col gap-3">
        {funds.map((fund) => (
          <FundItem
            key={idOf(fund)}
            legalEntityId={legalEntityId}
            fund={fund}
            name={names.get(fund.fundId) ?? ""}
            canDecide={canDecide}
          />
        ))}
      </ul>
    </section>
  );
}

export function PlacedGiftsSection({ canDecide }: { canDecide: boolean }) {
  const { read, found, failed, retry } = usePlacedFunds();

  return (
    <>
      {failed ? (
        <ReadingFailed
          old={read}
          title={
            read
              ? "The gifts your team placed may be out of date"
              : "The gifts your team placed couldn’t load"
          }
          onRetry={retry}
        />
      ) : null}
      {found ? <Funds found={found} canDecide={canDecide} /> : null}
    </>
  );
}
