"use client";

import {
  MetricCard,
  MetricGrid,
} from "@asym/ui/components/primitives/metric-card";
import type { MetricTone } from "@asym/ui/components/primitives/metric-card";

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

  const state = isError ? "unavailable" : isLoading ? "loading" : "ready";

  return (
    <section className="space-y-3">
      {heading && <h2 className="text-sm font-semibold">{heading}</h2>}
      <MetricGrid label={label} busy={isLoading}>
        {cards.map((card) => (
          <MetricCard
            key={card.label}
            label={card.label}
            value={
              typeof card.value === "number"
                ? card.value.toLocaleString("en-US")
                : card.value
            }
            // Helpers are computed from the cards' data, which is still empty
            // placeholder data while the report loads.
            detail={state === "ready" ? card.helper : undefined}
            tone={card.tone}
            state={state}
            unavailableReason="Couldn't load this report total."
          />
        ))}
      </MetricGrid>
    </section>
  );
}
