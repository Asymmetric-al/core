"use client";

import type {
  Payout,
  PayoutReading,
} from "@asym/api/admin/accounting/payouts-answer";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { AlertCircle, CreditCard } from "lucide-react";
import { useId, useRef } from "react";
import type { Ref } from "react";

import { Day, Moment } from "../moment";
import { ReadingFailed } from "../reading-failed";
import { ReadingStatus } from "../use-entries";
import { payoutsHref } from "./payout-address";
import { PayoutAmount } from "./payout-amount";
import {
  FAILURES,
  STATES,
  bankLabel,
  counted,
  dueInWords,
  statusLabel,
} from "./payout-words";
import { ShowMore } from "./show-more";
import { usePayouts } from "./use-payouts";

const TITLES = {
  loading: "Loading your payouts",
  failed: "Your payouts couldn’t load",
  old: "This list may be old",
};

function Reading({ reading }: { reading: PayoutReading }) {
  const { completeUntil, failure, lastCompleteAt, livemode } = reading;

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">
        {livemode ? null : "Test payments. "}
        {completeUntil ? (
          <>
            Complete up to <Moment at={completeUntil} />.
          </>
        ) : (
          "Asym hasn’t read every payout yet."
        )}
      </p>
      {failure ? (
        <Alert variant="warning" role="note">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>The last reading wasn’t complete</AlertTitle>
          <AlertDescription>
            <p>
              Payouts or their transactions may be missing. {FAILURES[failure]}
              {lastCompleteAt ? (
                <>
                  {" "}
                  The last full reading was <Moment at={lastCompleteAt} />.
                </>
              ) : null}
            </p>
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

function PayoutItem({
  payout,
  legalEntityId,
}: {
  payout: Payout;
  legalEntityId: string;
}) {
  const { label, variant } = STATES[payout.state];

  return (
    <li className="flex flex-col gap-1 py-3 text-sm">
      <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2">
        <Link
          href={payoutsHref({ entity: legalEntityId, payout: payout.payoutId })}
          className="font-medium tabular-nums underline underline-offset-4"
        >
          <PayoutAmount minor={payout.amountMinor} currency={payout.currency} />{" "}
          <span className="sr-only">
            payout of <Day on={payout.arrivalDate} />
          </span>
        </Link>
        <Badge variant={variant}>{label}</Badge>
        {payout.livemode ? null : (
          <Badge variant="secondary">Test payments</Badge>
        )}
      </div>
      <p className="text-muted-foreground">
        {statusLabel(payout)}, {dueInWords(payout)}{" "}
        <Day on={payout.arrivalDate} />
      </p>
      <p className="text-muted-foreground">{bankLabel(payout)}</p>
    </li>
  );
}

function howMany(
  { payouts, more }: Pick<ReturnType<typeof usePayouts>, "payouts" | "more">,
  readings: readonly PayoutReading[],
) {
  if (payouts.length > 0) {
    return `${counted(payouts.length, "payout")}${more ? " so far" : ""}, the newest first.`;
  }

  return readings.some(({ completeUntil }) => completeUntil === null)
    ? "No payout is read yet."
    : "There are no payouts yet.";
}

export function PayoutList({
  legalEntityId,
  headingRef,
}: {
  legalEntityId: string;
  headingRef: Ref<HTMLHeadingElement>;
}) {
  const headingId = useId();
  const countRef = useRef<HTMLParagraphElement>(null);
  const list = usePayouts(legalEntityId);
  const { readings, payouts } = list;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <h2
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className="text-lg font-semibold tracking-tight outline-none"
      >
        Your payouts
      </h2>
      <ReadingStatus
        titles={TITLES}
        shown={readings !== null}
        failed={list.failed}
        retry={list.retry}
      />
      {readings?.length === 0 ? (
        <Alert role="note">
          <CreditCard aria-hidden="true" />
          <AlertTitle>Asym doesn’t read payouts yet</AlertTitle>
          <AlertDescription>
            There’s nothing for your team to turn on. Until then, check your
            payouts with your payment processor.
          </AlertDescription>
        </Alert>
      ) : null}
      {readings?.map((reading, place) => (
        <Reading key={place} reading={reading} />
      ))}
      {readings && readings.length > 0 ? (
        <>
          {readings.every(({ livemode }) => !livemode) ? (
            <p className="text-sm text-muted-foreground">
              Asym reads only test payments for now, not real payouts.
            </p>
          ) : null}
          <p
            ref={countRef}
            tabIndex={-1}
            role="status"
            className="text-sm text-muted-foreground outline-none"
          >
            {howMany(list, readings)}
          </p>
        </>
      ) : null}
      {payouts.length > 0 ? (
        <ul
          aria-labelledby={headingId}
          className="flex flex-col divide-y divide-border"
        >
          {payouts.map((payout) => (
            <PayoutItem
              key={payout.payoutId}
              payout={payout}
              legalEntityId={legalEntityId}
            />
          ))}
        </ul>
      ) : null}
      {list.olderFailed ? (
        <ReadingFailed
          title="Earlier payouts couldn’t load"
          old
          onRetry={list.loadMore}
        />
      ) : null}
      {list.more && !list.olderFailed ? (
        <ShowMore
          label="Show earlier payouts"
          loading={list.loadingMore}
          onMore={list.loadMore}
          countRef={countRef}
        />
      ) : null}
    </section>
  );
}
