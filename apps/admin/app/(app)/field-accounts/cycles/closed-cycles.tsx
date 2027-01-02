"use client";

import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useId, useRef } from "react";

import { runDetached } from "../../_lib/route-guards";
import { Moment, useDayName } from "../../_lib/moment";
import { Fact } from "../../_lib/fact";
import { ReadProblem } from "../read-problem";
import { useShowMore } from "../show-more";
import {
  Amount,
  AuditDetails,
  Changes,
  Disclosure,
  Figures,
  FollowUps,
  PeriodFacts,
  WhatWasChecked,
} from "./cycle-parts";
import { counted, cycleName, laterItems, lateItems } from "./cycle-words";
import { useStatements } from "./cycles-api";

import type {
  ClosedSupportCycle,
  SupportCycleScope,
  SupportStatementsAnswer,
} from "@asym/api/field-accounts/cycles/answer";

type Statement = SupportStatementsAnswer["statements"][number];

function Account({
  statement,
  currency,
}: {
  statement: Statement;
  currency: string;
}) {
  const id = useId();
  const { label, lateItems: late, balanceNow, pendingNow } = statement;

  return (
    <Item
      variant="muted"
      size="sm"
      role="listitem"
      tabIndex={-1}
      aria-labelledby={id}
    >
      <ItemContent className="min-w-0 gap-3">
        <ItemTitle>
          <span id={id} dir="auto" className="wrap-anywhere">
            {label}
          </span>
        </ItemTitle>
        <Figures side={statement} currency={currency}>
          <Fact term="Support balance now">
            {balanceNow === null ? (
              "Today’s balance isn’t shown while gifts wait to be counted."
            ) : (
              <Amount minor={balanceNow} currency={currency} />
            )}
          </Fact>
        </Figures>
        {late > 0 ? (
          <p>
            {counted(late, "item", "items")} of an earlier period{" "}
            {late === 1 ? "is" : "are"} in here.
          </p>
        ) : null}
        {pendingNow !== null && pendingNow > 0 ? (
          <p>
            {counted(pendingNow, "gift is", "gifts are")} still being checked,
            so this balance may change.
          </p>
        ) : null}
      </ItemContent>
    </Item>
  );
}

function Accounts({
  scope,
  number,
  labelledBy,
}: {
  scope: SupportCycleScope;
  number: number;
  labelledBy: string;
}) {
  const items = useRef<HTMLDivElement>(null);
  const query = useStatements(scope, number);
  const statements = query.data?.pages.flatMap((page) => page.statements) ?? [];

  const showMore = useShowMore(items, statements.length, async () => {
    const more = await query.fetchNextPage({ cancelRefetch: false });

    return more.isSuccess;
  });

  return (
    <div className="flex flex-col items-start gap-3">
      <p className="max-w-prose">
        The first four figures are locked. The support balance now also has what
        came in after this cycle.
      </p>
      {query.isPending && !query.isPaused ? (
        <div role="status" className="w-full">
          <span className="sr-only">Loading the accounts</span>
          <Skeleton className="h-24 rounded-lg" />
        </div>
      ) : null}
      {query.isError ? (
        <ReadProblem
          title="The accounts couldn’t load"
          description="Check your connection, then use Refresh to try again."
        />
      ) : null}
      {query.isSuccess && statements.length === 0 ? (
        <p>There was no field account in this period.</p>
      ) : null}
      {statements.length > 0 ? (
        <ItemGroup
          ref={items}
          aria-labelledby={labelledBy}
          className="w-full gap-2"
        >
          {statements.map((statement) => (
            <Account
              key={statement.fieldAccountId}
              statement={statement}
              currency={scope.currency}
            />
          ))}
        </ItemGroup>
      ) : null}
      {query.hasNextPage ? (
        <Button
          variant="outline"
          size="sm"
          disabled={query.isFetching}
          focusableWhenDisabled
          onClick={() => runDetached(showMore())}
        >
          Show more
        </Button>
      ) : null}
    </div>
  );
}

function ClosedCycle({
  cycle,
  scope,
}: {
  cycle: ClosedSupportCycle;
  scope: SupportCycleScope;
}) {
  const id = useId();
  const dayName = useDayName();
  const { review, closedAt, closedBy } = cycle;
  const followUp = review.advisories.length > 0;

  return (
    <Item variant="outline" role="listitem" tabIndex={-1} aria-labelledby={id}>
      <ItemContent className="min-w-0 gap-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <ItemTitle>
            <h3 id={id}>{cycleName(review.number)}</h3>
          </ItemTitle>
          <Badge variant={followUp ? "warning" : "secondary"}>
            {followUp ? "Closed with follow-up" : "Closed"}
          </Badge>
        </div>
        <PeriodFacts review={review} />
        <Figures side={review.accountSide} currency={scope.currency} />
        <Changes review={review} currency={scope.currency} />
        {review.lateItems > 0 ? (
          <p className="max-w-prose">
            {lateItems(review.lateItems, dayName(review.startsOn))}
          </p>
        ) : null}
        {cycle.laterItems > 0 ? (
          <p className="max-w-prose">
            {laterItems(cycle.laterItems, dayName(review.through))}
          </p>
        ) : null}
        <FollowUps review={review} />
        <p className="text-muted-foreground wrap-anywhere">
          Closed on <Moment at={closedAt} />
          {closedBy ? (
            <>
              {" "}
              by <span dir="auto">{closedBy}</span>
            </>
          ) : null}
          .
        </p>
        <div className="flex w-full flex-col items-start gap-2">
          <Disclosure
            label="Field accounts in this cycle"
            about={cycleName(review.number)}
          >
            <Accounts scope={scope} number={review.number} labelledBy={id} />
          </Disclosure>
          <WhatWasChecked review={review} scope={scope} checks={cycle.checks} />
          <AuditDetails
            review={review}
            scope={scope}
            reviewedSha256={cycle.reviewedSha256}
            kept={cycle}
          />
        </div>
      </ItemContent>
    </Item>
  );
}

export function ClosedCycles({
  scope,
  cycles,
  more,
}: {
  scope: SupportCycleScope;
  cycles: readonly ClosedSupportCycle[];
  more: {
    has: boolean;
    failed: boolean;
    isFetching: boolean;
    read: () => Promise<boolean>;
  };
}) {
  const id = useId();
  const items = useRef<HTMLDivElement>(null);
  const showMore = useShowMore(items, cycles.length, more.read);

  return (
    <section
      aria-labelledby={id}
      className="flex w-full min-w-0 flex-col items-start gap-3"
    >
      <div className="flex flex-col gap-1">
        <h2 id={id} className="text-lg font-semibold tracking-tight">
          Closed cycles
        </h2>
        <p className="max-w-prose text-sm text-muted-foreground">
          These figures stay as they are. A gift or reversal that comes in later
          changes the support balance and goes into a later cycle.
        </p>
      </div>
      {cycles.length > 0 ? (
        <ItemGroup ref={items} aria-labelledby={id} className="w-full gap-3">
          {cycles.map((cycle) => (
            <ClosedCycle
              key={cycle.review.number}
              cycle={cycle}
              scope={scope}
            />
          ))}
        </ItemGroup>
      ) : (
        <p className="text-sm">No cycle is closed yet.</p>
      )}
      {more.failed ? (
        <ReadProblem
          title="The older cycles couldn’t load"
          description="Check your connection, then show more again."
        />
      ) : null}
      {more.has ? (
        <Button
          variant="outline"
          size="sm"
          disabled={more.isFetching}
          focusableWhenDisabled
          aria-describedby={id}
          onClick={() => runDetached(showMore())}
        >
          Show more
        </Button>
      ) : null}
    </section>
  );
}
