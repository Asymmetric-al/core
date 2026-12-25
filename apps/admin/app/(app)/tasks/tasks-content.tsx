"use client";

import { useMissionControlNeedsAttention } from "@asym/database/hooks";
import {
  MetricCard,
  MetricGrid,
} from "@asym/ui/components/primitives/metric-card";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useRef } from "react";

import { FollowUpsGrid } from "./follow-ups-grid";
import { reloadThenFocus } from "./reload-then-focus";
import { runDetached } from "../_lib/route-guards";

import { MORE_FOLLOW_UPS_OPEN } from "@/features/mission-control/needs-attention/attention-vocabulary";

export function TasksPageContent() {
  const query = useMissionControlNeedsAttention();
  const heading = useRef<HTMLHeadingElement>(null);
  const items = query.data?.items ?? [];

  let content: React.ReactNode;

  const retry = () =>
    runDetached(reloadThenFocus(query.refetch, () => heading.current));

  if (query.isLoadingError) {
    content = (
      <Alert variant="destructive">
        <AlertTitle>Couldn’t load follow-ups</AlertTitle>
        <AlertDescription>
          <p>{query.error.message}</p>
          <Button variant="outline" size="sm" onClick={retry}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  } else if (query.isPending) {
    content = (
      <div role="status" aria-label="Loading follow-ups">
        <Skeleton className="h-32 w-full" />
      </div>
    );
  } else {
    content = (
      <>
        <p className="text-sm text-muted-foreground">
          {query.data.hasMore ? `${MORE_FOLLOW_UPS_OPEN} ` : null}
          Counts below cover the follow-ups listed here. Retired issues are
          excluded.
        </p>
        <MetricGrid label="Urgency of listed follow-ups">
          <MetricCard
            label="Critical"
            value={items.filter((item) => item.urgency === "critical").length}
            detail="Handle these first"
          />
          <MetricCard
            label="High"
            value={items.filter((item) => item.urgency === "high").length}
            detail="Handle soon"
          />
        </MetricGrid>
        <FollowUpsGrid
          items={items}
          heading={heading}
          reload={query.refetch}
          refreshError={
            query.isRefetchError
              ? {
                  title: "Couldn’t refresh follow-ups",
                  message:
                    "This is the last loaded list. It may be out of date.",
                  onRetry: retry,
                }
              : null
          }
        />
      </>
    );
  }

  return (
    <PageShell
      title="Tasks"
      description="Mission Control flags these tasks for follow-up. When a record is linked, open it to resolve the issue. Close a monthly gift follow-up here once it is dealt with. Team to-dos are no longer available here."
      density="compact"
    >
      <section
        aria-labelledby="needs-attention-heading"
        className="flex flex-col gap-4"
      >
        <h2
          id="needs-attention-heading"
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold outline-none"
        >
          Needs attention
        </h2>
        {content}
      </section>
    </PageShell>
  );
}
