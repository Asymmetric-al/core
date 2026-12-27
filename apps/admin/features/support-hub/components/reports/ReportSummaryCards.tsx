"use client";

import {
  MetricCard,
  MetricGrid,
} from "@asym/ui/components/primitives/metric-card";
import type { MetricTone } from "@asym/ui/components/primitives/metric-card";
import type { ReactNode } from "react";

export function ReportSummaryRow({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-4 lg:gap-4 lg:[&>*:first-child]:col-span-3">
      {children}
    </div>
  );
}

interface SummaryCard {
  label: string;
  value: string | number;
  helper?: string;
  tone?: MetricTone;
}

interface ReportSummaryCardsProps {
  cards: SummaryCard[];
  heading?: string;
  isLoading?: boolean;
  isError?: boolean;
  /** Names the group for assistive technology. */
  label?: string;
}

/** Report totals on Mission Control's shared metric cards. */
export function ReportSummaryCards({
  cards,
  heading,
  isLoading = false,
  isError = false,
  label = "Report summary",
}: ReportSummaryCardsProps) {
  if (cards.length === 0) {
    return null;
  }

  let state: "ready" | "loading" | "unavailable" = "ready";

  if (isError) {
    state = "unavailable";
  } else if (isLoading) {
    state = "loading";
  }

  return (
    <section className="flex flex-col gap-3">
      {heading && <h2 className="text-sm font-semibold">{heading}</h2>}
      <MetricGrid label={label} busy={isLoading} className="flex-1">
        {cards.map((card) => (
          <MetricCard
            key={card.label}
            label={card.label}
            value={card.value.toLocaleString("en-US")}
            // Helpers are computed from the cards' data, which is still empty
            // placeholder data while the report loads.
            detail={
              state === "loading" ? (
                <span aria-hidden="true" className="@container block">
                  <span className="block h-8 @min-[15rem]:h-4" />
                </span>
              ) : (
                card.helper
              )
            }
            tone={card.tone}
            state={state}
            unavailableReason="Couldn't load this report total."
          />
        ))}
      </MetricGrid>
    </section>
  );
}
