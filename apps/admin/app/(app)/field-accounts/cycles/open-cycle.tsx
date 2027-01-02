"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { useId } from "react";

import { Moment, useDayName } from "../../_lib/moment";
import { Fact } from "../../_lib/fact";
import {
  AuditDetails,
  Changes,
  Figures,
  FollowUps,
  PeriodFacts,
  WhatWasChecked,
} from "./cycle-parts";
import {
  HOLDS,
  STATES,
  cycleName,
  laterItems,
  lateItems,
  scopeName,
} from "./cycle-words";

import type { AskToClose } from "./close-dialog";
import type {
  HeldGift,
  OpenSupportCycle,
  SupportCycleHold,
  SupportCycleReview,
  SupportCycleScope,
} from "@asym/api/field-accounts/cycles/answer";

function Gift({
  gift: { contributionId, giftId, givenOn },
  canOpen,
}: {
  gift: HeldGift;
  canOpen: boolean;
}) {
  const day = useDayName()(givenOn);

  return canOpen ? (
    <Link
      href={`/contributions?gift=${encodeURIComponent(contributionId ?? giftId)}`}
      className="underline underline-offset-4"
    >
      Open the gift of {day}
    </Link>
  ) : (
    `A gift of ${day}`
  );
}

function Hold({
  hold: { code, count, gifts, state, accounts },
  scope,
  checkedAt,
}: {
  hold: SupportCycleHold;
  scope: SupportCycleScope;
  checkedAt: string;
}) {
  const id = useId();
  const { capabilities } = useMC();
  const words = HOLDS[code];
  const more = count - gifts.length;

  const canOpen =
    capabilities.includes("admin.gifts.manage") &&
    capabilities.includes("contributions.view_detail");

  const next =
    state === "needs_finance_review" && (!canOpen || gifts.length === 0)
      ? "Ask your finance team to check the gift records for this cycle."
      : words.next;

  return (
    <Item variant="outline" size="sm" role="listitem" aria-labelledby={id}>
      <ItemContent className="min-w-0 gap-3">
        <ItemTitle>
          <h3 id={id} className="wrap-anywhere">
            {words.happened(count)}
          </h3>
        </ItemTitle>
        <dl className="flex max-w-prose flex-col gap-3">
          <Fact term="What it affects">
            {words.affects}
            {accounts && accounts.length > 0
              ? ` — ${accounts.join(", ")}.`
              : null}
          </Fact>
          <Fact term="Why it matters">{words.matters}</Fact>
          <Fact term="What to do next">
            {next}
            {code === "gift_on_wrong_account" &&
            capabilities.includes("field_accounts.view_integrity") ? (
              <Link
                className="block underline underline-offset-4"
                href={`/field-accounts/checks#entries_changed-${scope.legalEntityId}-${scope.currency}`}
              >
                Open Account checks
              </Link>
            ) : null}
            {gifts.length > 0 ? (
              <ul className="flex list-disc flex-col gap-1 pt-1 pl-5">
                {gifts.map((gift) => (
                  <li key={gift.giftId}>
                    <Gift gift={gift} canOpen={canOpen} />
                  </li>
                ))}
                {more > 0 ? (
                  <li>And {more.toLocaleString("en-US")} more</li>
                ) : null}
              </ul>
            ) : null}
          </Fact>
          <Fact term="Who takes care of it">{words.owner}</Fact>
          <Fact term="Last checked">
            <Moment at={checkedAt} />
          </Fact>
        </dl>
      </ItemContent>
    </Item>
  );
}

function Holds({
  cycle: { holds, checkedAt },
  scope,
  labelledBy,
}: {
  cycle: OpenSupportCycle;
  scope: SupportCycleScope;
  labelledBy: string;
}) {
  if (holds.length === 0) {
    return null;
  }

  const financeFirst = [...holds].sort(
    (a, b) =>
      Number(b.state === "needs_finance_review") -
      Number(a.state === "needs_finance_review"),
  );

  return (
    <div className="flex w-full flex-col gap-3 text-sm">
      <p className="max-w-prose">
        Use Refresh after any change. This cycle can close only after the period
        ends and all checks pass. Work on other legal entities and currencies
        can continue.
      </p>
      <ItemGroup aria-labelledby={labelledBy} className="w-full gap-2">
        {financeFirst.map((hold) => (
          <Hold
            scope={scope}
            key={hold.code}
            hold={hold}
            checkedAt={checkedAt}
          />
        ))}
      </ItemGroup>
    </div>
  );
}

function Reviewed({
  scope,
  cycle,
  review,
  labelledBy,
  isClosing,
  onAsk,
}: {
  scope: SupportCycleScope;
  cycle: OpenSupportCycle;
  review: SupportCycleReview;
  labelledBy: string;
  isClosing: boolean;
  onAsk: AskToClose | null;
}) {
  const dayName = useDayName();
  const { state, reviewedSha256, checkedAt } = cycle;
  const isReady = reviewedSha256 !== null && onAsk !== null;

  return (
    <>
      <PeriodFacts review={review} holdCount={cycle.holds.length}>
        <Fact term="Legal entity">{scope.legalEntityName}</Fact>
        <Fact term="Currency">{scope.currency.toUpperCase()}</Fact>
        <Fact term="Last checked">
          <Moment at={checkedAt} />
        </Fact>
      </PeriodFacts>
      {state === "collecting" && cycle.holds.length === 0 ? (
        <p className="text-sm">
          You can close this cycle after {dayName(review.through)}.
        </p>
      ) : null}
      <Holds scope={scope} cycle={cycle} labelledBy={labelledBy} />
      <Figures side={review.accountSide} currency={scope.currency} />
      <Changes review={review} currency={scope.currency} />
      {review.lateItems > 0 ? (
        <p className="max-w-prose text-sm">
          {lateItems(review.lateItems, dayName(review.startsOn))}
        </p>
      ) : null}
      {cycle.laterItems > 0 ? (
        <p className="max-w-prose text-sm">
          {laterItems(cycle.laterItems, dayName(review.through))}
        </p>
      ) : null}
      <FollowUps review={review} />
      {isReady ? (
        <Button
          disabled={isClosing}
          focusableWhenDisabled
          onClick={({ currentTarget }) =>
            onAsk({ scope, review, reviewedSha256 }, currentTarget)
          }
        >
          Close support cycle
        </Button>
      ) : null}
      <div className="flex w-full flex-col items-start gap-2">
        {isReady ? (
          <WhatWasChecked review={review} scope={scope} checks={null} />
        ) : null}
        <AuditDetails
          review={review}
          scope={scope}
          reviewedSha256={reviewedSha256}
        />
      </div>
    </>
  );
}

export function OpenCycle({
  scope,
  cycle,
  isClosing,
  onAsk,
}: {
  scope: SupportCycleScope;
  cycle: OpenSupportCycle;
  isClosing: boolean;
  onAsk: AskToClose | null;
}) {
  const id = useId();
  const { state, review } = cycle;

  const { label, tone } =
    state === "ready_for_close" && !onAsk
      ? STATES.needs_finance_review
      : STATES[state];

  return (
    <section
      aria-labelledby={id}
      className="flex w-full min-w-0 flex-col items-start gap-5"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id={id} className="text-lg font-semibold tracking-tight">
          {review ? cycleName(review.number) : "Open cycle"}
        </h2>
        <Badge variant={isClosing ? "info" : tone}>
          {isClosing ? "Closing" : label}
        </Badge>
      </div>
      {review ? (
        <Reviewed
          scope={scope}
          cycle={cycle}
          review={review}
          labelledBy={id}
          isClosing={isClosing}
          onAsk={onAsk}
        />
      ) : (
        <>
          <p className="text-sm font-medium wrap-anywhere">
            {scopeName(scope)}
          </p>
          <Holds scope={scope} cycle={cycle} labelledBy={id} />
        </>
      )}
      {state === "not_started" ? (
        <p className="max-w-prose text-sm">
          Field Accounts haven’t started here, so there is no cycle to close
          yet. Preparing the opening doesn’t start a cycle. Gifts go on as
          before.
        </p>
      ) : null}
    </section>
  );
}
