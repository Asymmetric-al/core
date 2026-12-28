"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMissionControlNeedsAttention } from "@asym/database/hooks";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { pageHeading, useLoadRetry } from "@asym/ui/hooks";
import { ChevronRight, TriangleAlert } from "lucide-react";
import { useId, useRef } from "react";

import { attentionUrgency } from "../../needs-attention/attention-vocabulary";

const SHOWN_GROUPS = 3;
const groupLayout = "grid gap-2 @min-[45rem]/attention:grid-cols-3";

function itemCount(count: number) {
  return count === 1 ? "1 item" : `${count} items`;
}

export function NeedsAttentionSummary() {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const query = useMissionControlNeedsAttention();
  const groups = query.data?.groups ?? [];
  const total = groups.reduce((sum, group) => sum + group.count, 0);

  const { failureView, error, retry, retrying } = useLoadRetry({
    error: query.isError,
    loading: query.fetchStatus !== "idle",
    onRetry: () => query.refetch({ cancelRefetch: false }),
    landing: (from) => (total ? heading.current : pageHeading(from)),
  });

  if (error) {
    return (
      <div
        ref={failureView}
        className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
        role="status"
      >
        <span>Couldn&apos;t check Needs attention.</span>
        <Button
          variant="ghost"
          size="sm"
          disabled={retrying}
          focusableWhenDisabled
          onClick={retry}
        >
          Retry
        </Button>
      </div>
    );
  }

  if (query.isLoading) {
    return (
      <div
        role="status"
        aria-label="Checking for follow-ups"
        className="@container/attention flex flex-col gap-3"
      >
        <div className="flex flex-col gap-1">
          <p className="text-lg font-semibold">Checking for follow-ups…</p>
          <Skeleton className="h-10 w-full max-w-md @md/attention:h-5" />
        </div>
        <div className={groupLayout}>
          {Array.from({ length: SHOWN_GROUPS }, (_, index) => (
            <Skeleton key={index} className="h-18" />
          ))}
        </div>
        <Skeleton className="h-18" />
      </div>
    );
  }

  const hasMore = query.data?.hasMore === true;

  if (total === 0) {
    return null;
  }

  const shown = groups.slice(0, SHOWN_GROUPS);
  const more = groups.length > shown.length;

  return (
    <section
      aria-labelledby={headingId}
      className="@container/attention flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <h2
          ref={heading}
          id={headingId}
          className="flex items-center gap-2 text-lg font-semibold text-foreground"
        >
          <TriangleAlert aria-hidden="true" className="size-4 text-warning" />
          Needs attention
        </h2>
        <p className="text-sm text-muted-foreground">
          {hasMore ? `More than ${itemCount(total)}` : itemCount(total)} in
          Contributions.{" "}
          {more
            ? `The ${shown.length} most urgent of ${groups.length} kinds are listed.`
            : "Most urgent first."}
        </p>
        {hasMore ? (
          <p className="text-xs text-muted-foreground">
            More follow-ups are open than are counted here. The most urgent and
            the oldest waiting receipts are counted first.
          </p>
        ) : null}
      </div>
      <ul className={groupLayout}>
        {shown.map((group) => {
          const badge = attentionUrgency(group.urgency);

          return (
            <li key={group.key} className="grid min-w-0 grid-cols-1">
              <Item
                variant="outline"
                size="sm"
                render={
                  <Link
                    href={`/contributions?attention=${encodeURIComponent(group.key)}`}
                  />
                }
              >
                <ItemContent className="min-w-0">
                  <ItemTitle className="max-w-full">
                    <span className="flex min-w-0 flex-wrap items-center gap-2 wrap-anywhere">
                      <span>{group.title}</span>
                      <Badge variant={badge.variant}>{badge.label}</Badge>
                    </span>
                  </ItemTitle>
                  <ItemDescription>{itemCount(group.count)}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <ChevronRight
                    aria-hidden="true"
                    className="size-4 text-muted-foreground"
                  />
                </ItemActions>
              </Item>
            </li>
          );
        })}
      </ul>
      <Item variant="outline" size="sm" render={<Link href="/contributions" />}>
        <ItemContent>
          <ItemTitle>Review in Contributions</ItemTitle>
          <ItemDescription>Open the follow-up queue.</ItemDescription>
        </ItemContent>
        <ItemActions>
          <ChevronRight
            aria-hidden="true"
            className="size-4 text-muted-foreground"
          />
        </ItemActions>
      </Item>
    </section>
  );
}
