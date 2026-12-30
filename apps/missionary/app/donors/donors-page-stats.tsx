"use client";

import { useMissionaryPortalSnapshot } from "@asym/database/hooks";
import { supportNotIncluded } from "@asym/missionary/components/money-units";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@asym/ui/components/shadcn/card";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { cn } from "@asym/ui/lib/utils";
import { Filter } from "lucide-react";
import * as React from "react";

import { formatCurrency } from "./donors-model";
import styles from "./donors-page-stats.module.css";
import { useDonorsPageViewFields } from "./use-donors-page-view";

const COMMITTED_UNAVAILABLE =
  "Committed amount unavailable: currencies are mixed or unknown.";

const MONTHLY_NOT_LOADED =
  "We couldn’t load your monthly partners. Refresh the page to try again.";

function StatCard({
  label,
  value,
  detail,
  note,
  reservedDetail = detail,
  loading = false,
  onClick,
  isActive,
}: {
  label: string;
  value: string | number;
  detail?: string;
  note?: string | null;
  reservedDetail?: string;
  /** Its numbers have not loaded: show placeholders, not zeros. */
  loading?: boolean;
  onClick?: () => void;
  isActive?: boolean;
}) {
  const content = (
    <Card className="h-full" aria-busy={loading || undefined}>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="@container/stat flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            {loading ? (
              <>
                <span className="sr-only">Loading…</span>
                <Skeleton className="h-7 w-12 sm:h-8" />
              </>
            ) : (
              <p className="text-xl font-semibold tracking-tight tabular-nums wrap-anywhere text-foreground @max-[7rem]/stat:text-lg sm:text-2xl">
                {value}
              </p>
            )}
            {onClick ? (
              <Filter
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
            ) : null}
          </div>
          {reservedDetail ? (
            <div className="grid text-sm text-muted-foreground *:col-start-1 *:row-start-1">
              {(loading || reservedDetail !== detail) && (
                <span
                  aria-hidden="true"
                  className={styles.reservedDetail}
                  data-reserved-detail={reservedDetail}
                />
              )}
              {loading ? (
                <Skeleton className="h-5 w-28 max-w-full" />
              ) : (
                <p>{detail}</p>
              )}
            </div>
          ) : null}
          {note && !loading ? (
            <p className="text-sm text-muted-foreground">{note}</p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );

  if (onClick) {
    // The tile doubles as a filter for the list below.
    return (
      <button
        type="button"
        onClick={onClick}
        aria-pressed={Boolean(isActive)}
        className={cn(
          "w-full cursor-pointer rounded-xl text-left transition-shadow hover:ring-1 hover:ring-ring/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          isActive && "ring-2 ring-primary",
        )}
      >
        {content}
      </button>
    );
  }

  return content;
}

export function PartnerStats({
  view,
}: {
  view: ReturnType<typeof useDonorsPageViewFields>;
}) {
  const {
    all: donorRows,
    hasMore: hasMoreDonors,
    selected: selectedDonor,
  } = view.donors;

  const { pledgeFilter, setPledgeFilter } = view.filters;
  const { showMonthlyPartners } = view.actions;
  const rosterLoading = view.status.isLoading;
  const rosterFailed = Boolean(view.status.error);
  const loadedCount = hasMoreDonors ? `${donorRows.length}+` : donorRows.length;
  const monthlyActive = pledgeFilter === "Active";
  // Committed support comes from the same source as Home, so the two agree
  // and anonymous partners' gifts are counted.
  const portalQuery = useMissionaryPortalSnapshot();
  const support = portalQuery.data?.support;

  // Offline, a load with nothing cached waits for the connection: pending
  // and paused, not `isLoading`. It has not answered, so it still loads.
  const portalLoading =
    portalQuery.isLoading || (portalQuery.isPending && portalQuery.isPaused);

  const unnamed = support?.unnamedMonthlyPartnerCount ?? 0;

  const committedAmount = formatCurrency(
    support?.recurringMonthlyCents,
    support?.recurringCurrency,
  );

  let committedDetail = `${committedAmount} a month committed`;

  const monthlyPartners = support?.monthlyPartnerCount ?? null;

  if (monthlyPartners === null) {
    committedDetail = MONTHLY_NOT_LOADED;
  } else if (monthlyPartners === 0) {
    committedDetail = "No committed amount to show";
  } else if (committedAmount === "Unavailable") {
    committedDetail = COMMITTED_UNAVAILABLE;
  }

  if (unnamed > 0) {
    committedDetail += ` · Includes ${unnamed} anonymous`;
  }

  return (
    // Below lg an open partner fills the page: the tiles step aside, like the
    // list does, so the partner starts at the top. "Back" brings both back.
    <div
      className={cn(
        "grid grid-cols-2 gap-3 sm:gap-4",
        selectedDonor && "max-lg:hidden",
      )}
    >
      <StatCard
        label="Partners"
        value={rosterFailed ? "Unavailable" : loadedCount}
        detail={hasMoreDonors ? "Loaded so far" : undefined}
        loading={rosterLoading}
      />
      <StatCard
        label="Monthly partners"
        value={monthlyPartners ?? "Unavailable"}
        loading={portalLoading}
        detail={committedDetail}
        note={supportNotIncluded(support)}
        reservedDetail={COMMITTED_UNAVAILABLE}
        onClick={() =>
          monthlyActive ? setPledgeFilter("All") : showMonthlyPartners()
        }
        isActive={monthlyActive}
      />
    </div>
  );
}

export function DonorsPageStats() {
  const view = useDonorsPageViewFields();

  return <PartnerStats view={view} />;
}
