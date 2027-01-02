"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";

import { Day, useDayName } from "../../_lib/moment";
import { Fact } from "../../_lib/fact";
import {
  CADENCES,
  FOLLOW_UPS,
  contents,
  counted,
  cycleName,
  evidenceOf,
  followUps,
  kindInWords,
  money,
  proofsOf,
  sizeOf,
} from "./cycle-words";

import type {
  SupportCycleReview,
  SupportCycleScope,
} from "@asym/api/field-accounts/cycles/answer";

type Side = SupportCycleReview["accountSide"];

export function Amount({
  minor,
  currency,
}: {
  minor: string;
  currency: string;
}) {
  return (
    <bdi className="tabular-nums">
      {minor.startsWith("-") ? (
        <>
          <span aria-hidden="true">{money(minor, currency)}</span>
          <span className="sr-only">minus {sizeOf(minor, currency)}</span>
        </>
      ) : (
        money(minor, currency)
      )}
    </bdi>
  );
}

export function Figures({
  side,
  currency,
  children,
}: {
  side: Side;
  currency: string;
  children?: ReactNode;
}) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
      <Fact term="At the start">
        <Amount minor={side.opening} currency={currency} />
      </Fact>
      <Fact term="Added">
        <Amount minor={side.increase} currency={currency} />
      </Fact>
      <Fact term="Taken off">
        <Amount minor={side.decrease.replace("-", "")} currency={currency} />
      </Fact>
      <Fact term="At the end">
        <span className="font-medium">
          <Amount minor={side.closing} currency={currency} />
        </span>
      </Fact>
      {children}
    </dl>
  );
}

export function Period({ startsOn, through }: SupportCycleReview) {
  return (
    <>
      <Day on={startsOn} /> to <Day on={through} />
    </>
  );
}

export function PeriodFacts({
  review,
  holdCount = 0,
  children,
}: {
  review: SupportCycleReview;
  holdCount?: number;
  children?: ReactNode;
}) {
  const { advisories } = review;

  return (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      <Fact term="Period">
        <Period {...review} />
      </Fact>
      {children}
      <Fact term="Checked">{contents(review)}</Fact>
      {holdCount > 0 ? (
        <Fact term="Before closing">
          {counted(holdCount, "issue", "issues")} to resolve
        </Fact>
      ) : (
        <Fact term="To follow up">
          {advisories.length > 0 ? followUps(advisories.length) : "Nothing"}
        </Fact>
      )}
    </dl>
  );
}

export function Changes({
  review: { kinds },
  currency,
}: {
  review: SupportCycleReview;
  currency: string;
}) {
  return kinds.length > 0 ? (
    <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
      {kinds.map((kind) => (
        <li key={kind.kind}>{kindInWords(kind, currency)}</li>
      ))}
    </ul>
  ) : (
    <p className="text-sm">
      No gifts or reversals have been counted in this cycle.
    </p>
  );
}

export function FollowUps({
  review: { advisories },
}: {
  review: SupportCycleReview;
}) {
  return advisories.length > 0 ? (
    <div className="flex max-w-prose flex-col gap-1 text-sm">
      <p className="font-medium">To follow up</p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {advisories.map(({ code, count }) => (
          <li key={code}>
            {FOLLOW_UPS[code].found(count)} {FOLLOW_UPS[code].next}
          </li>
        ))}
      </ul>
    </div>
  ) : null;
}

export function Disclosure({
  label,
  about,
  children,
}: {
  label: string;
  about: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="min-w-0">
      <CollapsibleTrigger
        render={
          <Button variant="outline" size="sm">
            {label}
            <span className="sr-only">, {about}</span>
            {open ? (
              <ChevronUp aria-hidden="true" />
            ) : (
              <ChevronDown aria-hidden="true" />
            )}
          </Button>
        }
      />
      <CollapsibleContent>
        <div className="pt-3 text-sm">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function WhatWasChecked({
  review,
  scope,
  checks,
}: {
  review: SupportCycleReview;
  scope: SupportCycleScope;
  checks: readonly string[] | null;
}) {
  const dayName = useDayName();

  return (
    <Disclosure label="What was checked" about={cycleName(review.number)}>
      <ul className="flex max-w-prose list-disc flex-col gap-1 pl-5">
        {[
          ...proofsOf(checks, review, scope, dayName),
          ...evidenceOf(review, scope.currency, dayName),
        ].map((words) => (
          <li key={words}>{words}</li>
        ))}
      </ul>
    </Disclosure>
  );
}

function Code({ children }: { children: string | null }) {
  return <span className="font-mono text-xs">{children ?? "None"}</span>;
}

export type Kept = {
  capturedCursor: number;
  contentSha256: string;
  checks: readonly string[];
};

const orderOf = (previousCursor: number, kept: Kept | null) => {
  if (!kept) {
    return `After ${previousCursor}`;
  }

  return kept.capturedCursor > previousCursor
    ? `${previousCursor + 1} to ${kept.capturedCursor}`
    : `None after ${previousCursor}`;
};

export function AuditDetails({
  review,
  scope: { currency },
  reviewedSha256,
  kept = null,
}: {
  review: SupportCycleReview;
  scope: SupportCycleScope;
  reviewedSha256: string | null;
  kept?: Kept | null;
}) {
  const { audit, controlSide, cadence, zone, number } = review;

  return (
    <Disclosure label="Audit details" about={cycleName(number)}>
      <dl className="flex flex-col gap-3">
        <Fact term="Time zone of its days">{zone}</Fact>
        <Fact term="Length">A cycle that ends {CADENCES[cadence]}</Fact>
        <Fact term="Items by the order in which they came in">
          {orderOf(audit.previousCursor, kept)}
        </Fact>
        <Fact term="Your organization’s own side, opposite to the accounts">
          <Amount minor={controlSide.opening} currency={currency} /> at the
          start, <Amount minor={controlSide.increase} currency={currency} />{" "}
          added, <Amount minor={controlSide.decrease} currency={currency} />{" "}
          taken off, <Amount minor={controlSide.closing} currency={currency} />{" "}
          at the end
        </Fact>
        <Fact term="Starting position">
          <Code>{audit.openingManifestId}</Code>
        </Fact>
        <Fact term="Digest of the starting position">
          <Code>{audit.openingManifestSha256}</Code>
        </Fact>
        <Fact term="Digest of the cycle before">
          <Code>{audit.previousSha256}</Code>
        </Fact>
        {kept ? (
          <>
            <Fact term="Digest of the accounts">
              <Code>{audit.linesSha256}</Code>
            </Fact>
            <Fact term="Digest of the items">
              <Code>{audit.itemsSha256}</Code>
            </Fact>
          </>
        ) : null}
        {reviewedSha256 ? (
          <Fact term="Digest of this review">
            <Code>{reviewedSha256}</Code>
          </Fact>
        ) : null}
        {kept ? (
          <>
            <Fact term="Digest of the closed cycle">
              <Code>{kept.contentSha256}</Code>
            </Fact>
            <Fact term="Checks that ran">
              <Code>{kept.checks.join(", ")}</Code>
            </Fact>
          </>
        ) : null}
      </dl>
    </Disclosure>
  );
}
