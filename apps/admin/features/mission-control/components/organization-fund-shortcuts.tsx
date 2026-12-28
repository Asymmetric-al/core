"use client";

import { formatMoney } from "@asym/api/money";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useOrganizationFundsSummary } from "@asym/database/hooks";
import type { CrmReportPeriod } from "@asym/database/hooks";
import { ORGANIZATION_FUND_SHORTCUT_LIMIT } from "@asym/database/types";
import type {
  AdminCrmReportCompleteness,
  OrganizationFundRestrictionClass,
  OrganizationFundSummary,
} from "@asym/database/types";
import { useIsHydrated } from "@asym/lib/hooks/use-locale-format";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import {
  MetricCard,
  MetricGrid,
} from "@asym/ui/components/primitives/metric-card";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import { pageHeading, useLoadRetry } from "@asym/ui/hooks";
import { ArrowRight } from "lucide-react";
import { useId, useRef } from "react";
import type { Ref } from "react";

import { mixedCurrencyNotice } from "./mixed-currency-notice";

export const RESTRICTION_CLASS_LABELS: Record<
  OrganizationFundRestrictionClass,
  string
> = {
  unrestricted: "Unrestricted",
  purpose_restricted: "Purpose-restricted",
};

export function pinnedOrganizationFunds(
  funds: readonly OrganizationFundSummary[],
): OrganizationFundSummary[] {
  return funds
    .filter((fund) => fund.shortcutRank !== null)
    .sort((left, right) => (left.shortcutRank ?? 0) - (right.shortcutRank ?? 0))
    .slice(0, ORGANIZATION_FUND_SHORTCUT_LIMIT);
}

export function fundsGivingHref(fundId: string) {
  return `/contributions?fundId=${encodeURIComponent(fundId)}`;
}

function giftWord(count: number) {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "gift" : "gifts"}`;
}

function money(cents: number, currencies: readonly string[]) {
  return formatMoney(cents, (currencies[0] ?? "usd").toUpperCase(), "en-US");
}

type FundCompleteness = Pick<
  AdminCrmReportCompleteness,
  "complete" | "withinLimit"
>;

export const ALL_TIME_PERIOD: CrmReportPeriod = {
  dateFrom: null,
  dateTo: null,
};

export function fundNetGivingText(fund: OrganizationFundSummary) {
  if (fund.netGivingCents !== null) {
    return money(fund.netGivingCents, fund.currencies);
  }

  return fund.currencies.includes("unknown")
    ? "currency not recorded"
    : "more than one currency";
}

function currencyNotice(currencies: readonly string[]) {
  return mixedCurrencyNotice(
    {
      currency: null,
      currencies: currencies.map((code) => code.toUpperCase()),
    },
    "net giving",
  );
}

function awaitingReviewText({ awaitingReview }: OrganizationFundSummary) {
  if (!awaitingReview || awaitingReview.giftCount === 0) {
    return null;
  }

  const { giftCount, amountCents, currencies } = awaitingReview;

  return amountCents === null
    ? `Awaiting review: ${giftWord(giftCount)} in more than one currency`
    : `Awaiting review: ${money(amountCents, currencies)} in ${giftWord(giftCount)}`;
}

function FundShortcutCard({ fund }: { fund: OrganizationFundSummary }) {
  const notice =
    fund.netGivingCents === null ? currencyNotice(fund.currencies) : null;

  const awaiting = awaitingReviewText(fund);

  const details = (
    <span className="flex h-full flex-col gap-1">
      {notice ? <span>{notice}</span> : null}
      <span>
        {RESTRICTION_CLASS_LABELS[fund.restrictionClass]} ·{" "}
        {giftWord(fund.giftCount)}
      </span>
      {awaiting ? <span>{awaiting}</span> : null}
      <ButtonLink
        render={<Link href={fundsGivingHref(fund.id)} />}
        variant="link"
        size="sm"
        className="mt-auto self-start"
        aria-label={`View gifts: ${fund.name}`}
      >
        View gifts
        <ArrowRight data-icon="inline-end" aria-hidden="true" />
      </ButtonLink>
    </span>
  );

  return (
    <MetricCard
      alignRows
      label={fund.name}
      value={
        fund.netGivingCents === null
          ? "—"
          : money(fund.netGivingCents, fund.currencies)
      }
      state={fund.netGivingCents === null ? "unavailable" : "ready"}
      unavailableReason={details}
      detail={details}
    />
  );
}

export function fundPeriodText(completeness: FundCompleteness | undefined) {
  if (completeness?.complete !== false) {
    return "all time";
  }

  return completeness.withinLimit === false
    ? "in the most recent gifts"
    : "all time, may be incomplete";
}

function incompleteText(completeness: FundCompleteness | undefined) {
  if (completeness?.complete !== false) {
    return null;
  }

  if (completeness.withinLimit === undefined) {
    return " These figures may leave out gifts from this period, so they are incomplete.";
  }

  return completeness.withinLimit
    ? " A fund, missionary or donor in this period couldn’t be read, so these figures are incomplete."
    : " This period has more giving than these figures cover, so they are incomplete.";
}

export function OrganizationFundShortcutsView({
  completeness,
  funds,
  headingRef,
  periodLabel,
}: {
  completeness?: FundCompleteness;
  funds: readonly OrganizationFundSummary[];
  headingRef?: Ref<HTMLHeadingElement>;
  periodLabel: string;
}) {
  const headingId = useId();
  const pinned = pinnedOrganizationFunds(funds);

  if (pinned.length === 0) {
    return null;
  }

  return (
    <section
      aria-labelledby={headingId}
      className="@container/funds flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <h2 ref={headingRef} id={headingId} className="text-lg font-semibold">
          Organization funds
        </h2>
        <p className="text-sm text-muted-foreground">
          Period net giving, {periodLabel.toLowerCase()}.{" "}
          {pinned.some((fund) => fund.awaitingReview === null)
            ? "Gifts awaiting review are not counted, and their figures couldn’t be loaded."
            : "Gifts awaiting review are not counted yet."}
          {incompleteText(completeness)}
        </p>
      </div>
      <MetricGrid
        label="Pinned organization funds"
        layout="auto-fit"
        className="gap-4 @md/metric-grid:@max-2xl/metric-grid:[&>:last-child:nth-child(odd)]:col-span-full"
      >
        {pinned.map((fund) => (
          <FundShortcutCard key={fund.id} fund={fund} />
        ))}
      </MetricGrid>
    </section>
  );
}

export function OrganizationFundShortcuts({
  period,
  periodLabel,
  enabled = true,
}: {
  period: CrmReportPeriod;
  periodLabel: string;
  enabled?: boolean;
}) {
  const hydrated = useIsHydrated();
  const heading = useRef<HTMLHeadingElement>(null);

  const { summary, isError, isLoading, onRefresh } =
    useOrganizationFundsSummary(period, {
      enabled,
    });

  const { failureView, error, retry, retrying } = useLoadRetry({
    error: isError,
    loading: isLoading,
    onRetry: () => onRefresh({ cancelRefetch: false }),
    landing: (from) => heading.current ?? pageHeading(from),
    resetKey: enabled ? JSON.stringify([period.dateFrom, period.dateTo]) : null,
  });

  const nothingPinned =
    summary !== null && pinnedOrganizationFunds(summary.funds).length === 0;

  if (!hydrated || !enabled || nothingPinned) {
    return null;
  }

  return (
    <>
      {error ? (
        <div ref={failureView} aria-busy={retrying}>
          <DataGridRefreshNotice
            className="px-0"
            error={{
              title: summary
                ? "Couldn’t refresh the pinned organization funds"
                : "Couldn’t load the pinned organization funds.",
              message: summary
                ? "These figures may be out of date."
                : "Try again to check which funds are pinned.",
              onRetry: retry,
            }}
          />
        </div>
      ) : null}
      {summary ? (
        <OrganizationFundShortcutsView
          completeness={summary.completeness}
          funds={summary.funds}
          headingRef={heading}
          periodLabel={periodLabel}
        />
      ) : null}
    </>
  );
}
