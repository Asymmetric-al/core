"use client";

import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  costLineInWords,
  costTotalsInWords,
  costsCounted,
  listedCost,
} from "./cost-words";
import { ReadingFailed } from "./reading-failed";
import { Moment, useMonthName } from "./moment";
import {
  listedPayout,
  payoutLineInWords,
  payoutTotalsInWords,
  stepsCounted,
} from "./payout-release-words";
import { Shortfalls } from "./refund-review";
import {
  listedRefund,
  refundTotalsInWords,
  refundsCounted,
} from "./refund-words";
import {
  CostEntries,
  MoneyEntries,
  PayoutEntries,
  RecordedLines,
  RefundEntries,
  ReleaseEntries,
} from "./release-lines";
import { giftsInWords, inMoney } from "./release-words";
import { loadRelease, releaseQueryKey } from "./releases-api";
import { decisionTotalsInWords } from "./settle-money-words";

import type {
  ReleaseDetail,
  ReleaseSummary,
} from "@asym/api/admin/accounting/releases-answer";

function GiftContents({ release }: { release: ReleaseDetail }) {
  const { currency, legalEntityId, sequence } = release;
  const gifts = release.gifts.map((gift) => ({ ...gift, currency }));

  return (
    <>
      <RecordedLines
        lines={release.recorded}
        gifts={gifts}
        currency={currency}
      />
      <ReleaseEntries
        legalEntityId={legalEntityId}
        sequence={sequence}
        gifts={gifts}
      />
    </>
  );
}

function RefundContents({ release }: { release: ReleaseDetail }) {
  const { currency, legalEntityId, refunds, sequence } = release;

  return (
    <>
      <RecordedLines
        lines={release.recorded}
        gifts={refunds.map((refund) =>
          listedRefund({
            ...refund,
            currency,
            happenedOn: refund.dates.happenedOn,
          }),
        )}
        currency={currency}
        counted={refundsCounted}
      />
      <Shortfalls
        shortfalls={release.shortfalls}
        currency={currency}
        released
      />
      <RefundEntries
        legalEntityId={legalEntityId}
        sequence={sequence}
        refunds={refunds}
        currency={currency}
      />
      {release.money.length > 0 ? (
        <MoneyEntries
          legalEntityId={legalEntityId}
          sequence={sequence}
          money={release.money}
        />
      ) : null}
    </>
  );
}

function CostContents({ release }: { release: ReleaseDetail }) {
  const { costs, legalEntityId, sequence } = release;

  return (
    <>
      <RecordedLines
        lines={release.recorded}
        gifts={costs.map((cost) =>
          listedCost({ ...cost, happenedOn: cost.dates.happenedOn }),
        )}
        currency={release.currency}
        counted={costsCounted}
        wordsOf={costLineInWords}
      />
      <CostEntries
        legalEntityId={legalEntityId}
        sequence={sequence}
        costs={costs}
      />
    </>
  );
}

function PayoutContents({ release }: { release: ReleaseDetail }) {
  const { payouts, legalEntityId, sequence } = release;

  return (
    <>
      <RecordedLines
        lines={release.recorded}
        gifts={payouts.map((payout) =>
          listedPayout({ ...payout, happenedOn: payout.dates.happenedOn }),
        )}
        currency={release.currency}
        counted={stepsCounted}
        wordsOf={payoutLineInWords}
      />
      <PayoutEntries
        legalEntityId={legalEntityId}
        sequence={sequence}
        payouts={payouts}
      />
    </>
  );
}

function MoneyContents({ release }: { release: ReleaseDetail }) {
  return (
    <>
      <RecordedLines
        lines={release.recorded}
        gifts={[]}
        currency={release.currency}
      />
      <MoneyEntries
        legalEntityId={release.legalEntityId}
        sequence={release.sequence}
        money={release.money}
      />
    </>
  );
}

const CONTENTS = {
  gifts: GiftContents,
  refunds: RefundContents,
  costs: CostContents,
  payouts: PayoutContents,
  money: MoneyContents,
};

function totalsInWords({
  holds,
  amount,
  refundTotals,
  costTotals,
  payoutTotals,
  currency,
}: Pick<
  ReleaseSummary,
  | "holds"
  | "amount"
  | "refundTotals"
  | "costTotals"
  | "payoutTotals"
  | "currency"
>) {
  if (holds === "money") {
    return decisionTotalsInWords(amount);
  }

  if (payoutTotals) {
    return payoutTotalsInWords(payoutTotals);
  }

  if (costTotals) {
    return costTotalsInWords(costTotals);
  }

  return refundTotals ? refundTotalsInWords(refundTotals, currency) : null;
}

function Contents({ release }: { release: ReleaseDetail }) {
  const Held = CONTENTS[release.holds];
  const totals = totalsInWords(release);

  return (
    <div className="flex flex-col gap-4 pt-2">
      {totals ? <p>In this release: {totals}.</p> : null}
      <Held release={release} />
      <dl className="flex flex-col gap-1 text-muted-foreground">
        <div>
          <dt className="inline">Rules and funds: </dt>
          <dd className="inline">
            version {release.policyVersion} of your rules
            {release.mappingVersion === null
              ? null
              : `, version ${release.mappingVersion} of the funds for your missionaries`}
          </dd>
        </div>
        <div>
          <dt className="inline">Fingerprint of the review: </dt>
          <dd className="inline font-mono text-xs break-all">
            {release.reviewSha256}
          </dd>
        </div>
        <div>
          <dt className="inline">Fingerprint of the evidence: </dt>
          <dd className="inline font-mono text-xs break-all">
            {release.evidenceSha256}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function OpenedRelease({
  legalEntityId,
  id,
  sequence,
}: {
  legalEntityId: string;
  id: string;
  sequence: number;
}) {
  const { data, isError, refetch } = useQuery({
    queryKey: releaseQueryKey(legalEntityId, id),
    queryFn: ({ signal }) => loadRelease(legalEntityId, id, signal),
    retry: false,
  });

  if (data?.state === "found") {
    return <Contents release={data.release} />;
  }

  return isError || data ? (
    <ReadingFailed
      title={`Release ${sequence} couldn’t load`}
      onRetry={() => runDetached(refetch())}
    />
  ) : (
    <div role="status" aria-label={`Loading release ${sequence}`}>
      <Skeleton className="h-32 rounded-lg" />
    </div>
  );
}

function ReleaseItem({
  legalEntityId,
  release,
}: {
  legalEntityId: string;
  release: ReleaseSummary;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const month = useMonthName()(release.periodStart);

  return (
    <li className="flex flex-col gap-2 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium">Release {release.sequence}</p>
          <Badge variant="success">Posted</Badge>
        </div>
        <Button
          variant="outline"
          size="sm"
          aria-expanded={open}
          aria-controls={`${id}-contents`}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide" : "Show"} release {release.sequence}
        </Button>
      </div>
      <div className="flex flex-col gap-0.5 text-muted-foreground">
        <p>
          {month}:{" "}
          {totalsInWords(release) ??
            `${giftsInWords(release.giftCount)}, ${inMoney(release.amount, release.currency)}`}
        </p>
        <p className="wrap-anywhere">
          Released <Moment at={release.releasedAt} />
          {release.releasedByName ? ` by ${release.releasedByName}` : null}
        </p>
        <p className="wrap-anywhere">Checked: {release.reason}</p>
      </div>
      <div id={`${id}-contents`}>
        {open ? (
          <OpenedRelease
            legalEntityId={legalEntityId}
            id={release.id}
            sequence={release.sequence}
          />
        ) : null}
      </div>
    </li>
  );
}

export function ReleaseItems({
  legalEntityId,
  releases,
}: {
  legalEntityId: string;
  releases: readonly ReleaseSummary[];
}) {
  const headingId = useId();

  return (
    <div className="flex flex-col">
      <h3 id={headingId} className="text-base font-medium">
        Releases so far
      </h3>
      {releases.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">None yet.</p>
      ) : (
        <ul
          aria-labelledby={headingId}
          className="flex flex-col divide-y divide-border"
        >
          {releases.map((release) => (
            <ReleaseItem
              key={release.id}
              legalEntityId={legalEntityId}
              release={release}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
