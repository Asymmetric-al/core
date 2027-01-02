"use client";

import type {
  Payout,
  PayoutBankLine,
  PayoutDetail as Detail,
} from "@asym/api/admin/accounting/payouts-answer";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import { AlertCircle } from "lucide-react";
import { useId } from "react";
import type { ReactNode, Ref } from "react";

import { Day, Moment, useDayName } from "../moment";
import { booksInWords } from "../processor-money-words";
import { ReadingStatus } from "../use-entries";
import { payoutsHref } from "./payout-address";
import { PayoutAmount } from "./payout-amount";
import { BalanceActivity, PayoutParts } from "./payout-parts";
import { PayoutTransactions } from "./payout-transactions";
import {
  STATES,
  bankInWords,
  comparesWithBank,
  differenceInWords,
  dueInWords,
  feeCheckInWords,
  giftsInWords,
  transferInWords,
} from "./payout-words";
import { usePayout } from "./use-payouts";

const TITLES = {
  loading: "Loading this payout",
  failed: "This payout couldn’t load",
  old: "This may be out of date",
};

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="flex flex-col gap-1 wrap-anywhere">{children}</dd>
    </div>
  );
}

function Standing({ detail }: { detail: Detail }) {
  const dayName = useDayName();
  const { payout, composition } = detail;
  const { label, variant, says } = STATES[payout.state];

  return (
    <dl className="grid gap-x-6 gap-y-4 text-sm sm:grid-cols-2">
      <Fact term="What it’s made of">
        <span>
          <Badge variant={variant}>{label}</Badge>
        </span>
        <span>{says}</span>
        {payout.unreadSince ? (
          <span className="text-muted-foreground">
            Couldn’t be read since <Moment at={payout.unreadSince} />.
          </span>
        ) : null}
        {composition && payout.readAt ? (
          <span className="text-muted-foreground">
            Read <Moment at={payout.readAt} />
          </span>
        ) : null}
      </Fact>
      <Fact term="Gifts in Asym">
        {composition ? giftsInWords(composition) : "Not known for this payout."}
      </Fact>
      <Fact term="Transfer">{transferInWords(payout)}</Fact>
      <Fact term="Bank">{bankInWords(detail)}</Fact>
      <Fact term="Fee check">{feeCheckInWords(detail)}</Fact>
      <Fact term="Books">
        {booksInWords(detail, dayName).map((line) => (
          <span key={line}>{line}</span>
        ))}
      </Fact>
    </dl>
  );
}

function BankLines({
  lines,
  payout,
}: {
  lines: readonly PayoutBankLine[];
  payout: Payout;
}) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="font-semibold tracking-tight">
        Bank rows near its day
      </h3>
      <p className="text-sm text-muted-foreground">
        From 3 days before it was due to 7 days after, the closest amounts
        first. Nothing here matches a row to this payout.
      </p>
      <ul
        aria-labelledby={headingId}
        className="flex flex-col divide-y divide-border"
      >
        {lines.map((line) => (
          <li
            key={line.observationId}
            className="flex flex-col gap-1 py-3 text-sm"
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="min-w-0 flex-1 basis-40 font-medium">
                <Day on={line.bankDate} />
              </span>
              <span className="font-medium tabular-nums">
                <PayoutAmount
                  minor={line.amountMinor}
                  currency={payout.currency}
                />
              </span>
            </div>
            <p>{differenceInWords(line.differenceMinor, payout)}</p>
            <p className="wrap-anywhere text-muted-foreground">
              {line.bankAccount}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Unknown({ legalEntityId }: { legalEntityId: string }) {
  return (
    <Alert role="note">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>You can’t open this payout</AlertTitle>
      <AlertDescription>
        <p>
          Asym has no payout with this address, or your active assignment can’t
          see it.
        </p>
        <ButtonLink
          variant="outline"
          size="sm"
          render={<Link href={payoutsHref({ entity: legalEntityId })} />}
        >
          Show your payouts
        </ButtonLink>
      </AlertDescription>
    </Alert>
  );
}

export function PayoutDetail({
  legalEntityId,
  payoutId,
  headingRef,
}: {
  legalEntityId: string;
  payoutId: string;
  headingRef: Ref<HTMLHeadingElement>;
}) {
  const headingId = useId();
  const partsId = useId();
  const reading = usePayout(legalEntityId, payoutId);
  const detail = reading.unknown ? null : reading.detail;
  const payout = detail?.payout;
  const composition = detail?.composition;

  return (
    <article aria-labelledby={headingId} className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className="text-lg font-semibold tracking-tight outline-none"
          >
            {payout ? (
              <>
                Payout of{" "}
                <PayoutAmount
                  minor={payout.amountMinor}
                  currency={payout.currency}
                />
              </>
            ) : (
              "Payout"
            )}
          </h2>
          {payout && !payout.livemode ? (
            <Badge variant="secondary">Test payments</Badge>
          ) : null}
        </div>
        {payout ? (
          <p className="text-sm text-muted-foreground">
            Created <Moment at={payout.createdAt} />, {dueInWords(payout)}{" "}
            <Day on={payout.arrivalDate} />
          </p>
        ) : null}
        <p className="text-sm text-muted-foreground wrap-anywhere">
          {payoutId}
        </p>
      </header>
      {reading.unknown ? (
        <Unknown legalEntityId={legalEntityId} />
      ) : (
        <ReadingStatus
          titles={TITLES}
          shown={detail !== null}
          failed={reading.failed}
          retrying={reading.retrying}
          retry={reading.retry}
        />
      )}
      {detail ? (
        <>
          <Standing detail={detail} />
          {detail.balanceWindow ? (
            <BalanceActivity activity={detail.balanceWindow} />
          ) : null}
          {composition ? (
            <section aria-labelledby={partsId} className="flex flex-col gap-3">
              <h3 id={partsId} className="font-semibold tracking-tight">
                By fund
              </h3>
              <PayoutParts payout={detail.payout} composition={composition} />
            </section>
          ) : null}
          {detail.bankLines.length > 0 &&
          comparesWithBank(detail.payout.currency) ? (
            <BankLines lines={detail.bankLines} payout={detail.payout} />
          ) : null}
          {composition && reading.transactions.length > 0 ? (
            <PayoutTransactions
              transactions={reading.transactions}
              total={
                detail.payout.transactionCount ?? reading.transactions.length
              }
              reading={reading}
            />
          ) : null}
        </>
      ) : null}
    </article>
  );
}
