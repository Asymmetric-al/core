"use client";

import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import {
  MetricCard,
  MetricGrid,
} from "@asym/ui/components/primitives/metric-card";
import type { MetricState } from "@asym/ui/components/primitives/metric-card";

import { useSupportConversations } from "../../hooks/use-support-conversations";
import { useSupportInboxStats } from "../../hooks/use-support-stats";
import { useUnassignedConversations } from "../../hooks/use-unassigned-conversations";
import { formatSupportDuration } from "../../lib/format-duration";

interface StatsStripProps {
  /** Optional inbox scope; null counts across every inbox in the tenant. */
  inboxId?: string | null;
}

function metricStateOf({
  loading,
  unavailable,
}: {
  loading: boolean;
  unavailable: boolean;
}): MetricState {
  if (unavailable) {
    return "unavailable";
  }

  return loading ? "loading" : "ready";
}

/**
 * The inbox totals on Mission Control's shared metric cards. "Unassigned"
 * counts exactly what the Unassigned view lists, so the card and the tab
 * never disagree. Details stay one line on a phone card, so the first
 * conversation is not pushed below the fold.
 */
export function StatsStrip({ inboxId = null }: StatsStripProps) {
  const stats = useSupportInboxStats({ inboxId });
  const conversations = useSupportConversations();
  const unassigned = useUnassignedConversations({ inboxId });
  const loading = conversations.isLoading || stats.isLoading;
  const unavailable = conversations.isError && !conversations.isStale;

  const metricState = {
    state: metricStateOf({ loading, unavailable }),
    unavailableReason: "Couldn't load the inbox totals.",
  } as const;

  const openCount =
    stats.data.buckets.find((bucket) => bucket.status === "open")?.count ?? 0;

  const unassignedCount = unassigned.counts?.total ?? 0;

  const refresh = async () => {
    await Promise.all([conversations.refetch(), unassigned.refetch()]);
  };

  return (
    <>
      {conversations.isStale || unassigned.isStale ? (
        <DataGridRefreshNotice
          className="px-0"
          error={{
            title: "Couldn’t refresh the inbox totals",
            message:
              "These are the last loaded totals. They may be out of date.",
            onRetry: () => {
              refresh().catch(globalThis.reportError);
            },
          }}
        />
      ) : null}
      <MetricGrid label="Inbox summary" busy={loading || unassigned.isLoading}>
        <MetricCard
          label="Open"
          value={openCount}
          {...metricState}
          detail="New and ongoing"
        />
        <MetricCard
          label="Unassigned"
          value={unassignedCount}
          {...metricState}
          state={metricStateOf({
            loading: unassigned.isLoading,
            unavailable: unassigned.isError && !unassigned.isStale,
          })}
          detail="Unfinished, no agent"
          tone={unassignedCount > 0 ? "attention" : "default"}
        />
        <MetricCard
          label="Past due"
          value={stats.data.pastDueCount}
          {...metricState}
          detail="Past the reply target"
          tone={
            !loading && !unavailable && stats.data.pastDueCount > 0
              ? "critical"
              : "default"
          }
        />
        <MetricCard
          label="First reply"
          value={formatSupportDuration(stats.data.averageFirstResponseMinutes)}
          {...metricState}
          detail="Inbox average"
        />
      </MetricGrid>
    </>
  );
}
