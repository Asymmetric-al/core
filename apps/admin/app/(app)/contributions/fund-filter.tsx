"use client";

import { formatMoney } from "@asym/api/money";
import { useOrganizationFundGifts } from "@asym/database/hooks";
import type { OrganizationFundGiftsSelection } from "@asym/database/hooks";
import { OFFLINE_GIFTS_NOT_SHOWN } from "@asym/lib/payments/payment-status-language";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import { Button } from "@asym/ui/components/shadcn/button";
import { focusOn, pageHeading, useFocusHandoff } from "@asym/ui/hooks";

import { runDetached } from "../_lib/route-guards";

import type { Contribution } from "./types";
import type { OrganizationFundGiftsResponse } from "@asym/database/types";

import { mixedCurrencyNotice } from "@/features/mission-control/components/mixed-currency-notice";
import { RESTRICTION_CLASS_LABELS } from "@/features/mission-control/components/organization-fund-shortcuts";

export function readContributionFundSelection(
  searchParams: URLSearchParams,
): OrganizationFundGiftsSelection | null {
  const fundId = searchParams.get("fundId");

  if (fundId) {
    return { fundId };
  }

  return searchParams.get("funds") === "organization" ? { fundId: null } : null;
}

export function contributionFundHref(
  pathname: string,
  searchParams: URLSearchParams,
  selection: OrganizationFundGiftsSelection | null,
) {
  const params = new URLSearchParams(searchParams.toString());
  params.delete("fundId");
  params.delete("funds");

  if (selection?.fundId) {
    params.set("fundId", selection.fundId);
  } else if (selection) {
    params.set("funds", "organization");
  }

  const query = params.toString();

  return query ? `${pathname}?${query}` : pathname;
}

export function useContributionFundScope(searchParams: URLSearchParams) {
  const selection = readContributionFundSelection(searchParams);

  return { selection, ...useOrganizationFundGifts(selection) };
}

export type ContributionFundScope = ReturnType<typeof useContributionFundScope>;

export function scopeContributionsToFund(
  rows: Contribution[],
  scope: Pick<ContributionFundScope, "selection" | "gifts">,
): Contribution[] {
  if (!scope.selection) {
    return rows;
  }

  if (!scope.gifts) {
    return [];
  }

  const donationIds = new Set(scope.gifts.donationIds);

  return rows.filter((row) => donationIds.has(row.id));
}

function giftWord(count: number) {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "gift" : "gifts"}`;
}

function fundFigures(gifts: OrganizationFundGiftsResponse) {
  if (gifts.netGivingCents === null) {
    return `${giftWord(gifts.giftCount)}, all time. ${
      mixedCurrencyNotice(
        {
          currency: null,
          currencies: gifts.currencies.map((code) => code.toUpperCase()),
        },
        "net giving",
      ) ?? ""
    }`;
  }

  const money = formatMoney(
    gifts.netGivingCents,
    (gifts.currencies[0] ?? "usd").toUpperCase(),
    "en-US",
  );

  return `${money} net giving in ${giftWord(gifts.giftCount)}, all time, as in Reports.`;
}

function failureText(status: number | null) {
  if (status === 404) {
    return "This fund isn’t one of your organization’s funds, so no gifts are shown.";
  }

  if (status === 400) {
    return "That fund link isn’t valid, so no gifts are shown.";
  }

  if (status === 422) {
    return "There are too many gifts to add up right now, so none are shown. Try again in a few minutes.";
  }

  return "Couldn’t load this fund’s gifts, so none are shown.";
}

function FundFilterStatus({
  scope,
  shownCount,
}: {
  scope: ContributionFundScope;
  shownCount: number;
}) {
  const { gifts } = scope;

  const failureView = useFocusHandoff(
    (from) =>
      focusOn(from.closest<HTMLElement>("section")) ||
      focusOn(pageHeading(from)),
  );

  if (scope.isError) {
    return (
      <div
        key="fund-filter-load-error"
        ref={failureView}
        role="alert"
        className="flex flex-wrap items-center gap-2 text-sm"
      >
        <span>{failureText(scope.errorStatus)}</span>
        {scope.errorStatus === null ||
        scope.errorStatus === 422 ||
        scope.errorStatus >= 500 ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              runDetached(scope.onRefresh());
            }}
          >
            Try again
          </Button>
        ) : null}
      </div>
    );
  }

  if (!gifts) {
    return (
      <p
        key="fund-filter-loading"
        role="status"
        className="text-sm text-muted-foreground"
      >
        Loading the fund’s gifts…
      </p>
    );
  }

  return (
    <div
      key="fund-filter-ready"
      className="flex flex-col gap-1 text-sm text-muted-foreground"
    >
      {scope.refreshError ? (
        <div key="fund-filter-refresh-notice" ref={failureView}>
          <DataGridRefreshNotice
            className="px-0"
            error={{
              title: "Couldn’t refresh gifts for this filter",
              message: "The gifts and totals shown may be out of date.",
              onRetry: () => runDetached(scope.onRefresh()),
            }}
          />
        </div>
      ) : null}
      <p>
        {gifts.fund
          ? `${RESTRICTION_CLASS_LABELS[gifts.fund.restrictionClass]} · `
          : null}
        {fundFigures(gifts)}
      </p>
      <p>
        Each row shows the whole gift; the total counts only the{" "}
        {gifts.fund ? "fund’s" : "organization funds’"} share.
      </p>
      <p>{OFFLINE_GIFTS_NOT_SHOWN}</p>
      {shownCount < gifts.giftCount ? (
        <p>
          Showing {shownCount.toLocaleString("en-US")} of{" "}
          {giftWord(gifts.giftCount)}.
        </p>
      ) : null}
      {gifts.completeness.complete ? null : (
        <p>These results may be incomplete.</p>
      )}
    </div>
  );
}

export function ContributionsFundFilterBar({
  scope,
  shownCount,
  canChooseOrganizationFunds = false,
  onChange,
}: {
  scope: ContributionFundScope;
  shownCount: number;
  canChooseOrganizationFunds?: boolean;
  onChange: (selection: OrganizationFundGiftsSelection | null) => void;
}) {
  if (!scope.selection) {
    return canChooseOrganizationFunds ? (
      <div className="flex">
        <Button
          variant="outline"
          size="sm"
          onClick={() => onChange({ fundId: null })}
        >
          Organization funds
        </Button>
      </div>
    ) : null;
  }

  const fund = scope.gifts?.fund;
  let title = "Organization funds";

  if (scope.selection.fundId) {
    title = fund
      ? `Fund: ${fund.name}${fund.isActive ? "" : " (closed)"}`
      : "Fund";
  }

  return (
    <section
      aria-label="Fund filter"
      className="flex flex-col gap-3 rounded-lg border bg-card p-3 sm:flex-row sm:items-start sm:justify-between"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-medium break-words">{title}</p>
        <FundFilterStatus scope={scope} shownCount={shownCount} />
      </div>
      <div className="flex flex-wrap gap-2">
        {scope.selection.fundId ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onChange({ fundId: null })}
          >
            All organization funds
          </Button>
        ) : null}
        <Button variant="ghost" size="sm" onClick={() => onChange(null)}>
          Clear fund filter
        </Button>
      </div>
    </section>
  );
}
