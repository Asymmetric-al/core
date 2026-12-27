"use client";

import { useMissionControlNeedsAttention } from "@asym/database/hooks";
import {
  MetricCard,
  MetricGrid,
} from "@asym/ui/components/primitives/metric-card";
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
import { TasksPageShell } from "./tasks-page-shell";
import { runDetached } from "../_lib/route-guards";

import { MORE_FOLLOW_UPS_OPEN } from "@/features/mission-control/needs-attention/attention-vocabulary";

function FollowUps({
  heading,
}: {
  heading: React.RefObject<HTMLHeadingElement | null>;
}) {
  const query = useMissionControlNeedsAttention();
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

  return content;
}

export function TasksPageContent() {
  const heading = useRef<HTMLHeadingElement>(null);

  return (
    <TasksPageShell headingRef={heading}>
      <FollowUps heading={heading} />
    </TasksPageShell>
  );
}
