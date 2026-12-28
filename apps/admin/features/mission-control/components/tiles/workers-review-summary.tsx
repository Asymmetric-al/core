"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useUnreviewedWorkersCount } from "@asym/database/hooks";
import { readKeptLoad } from "@asym/database/load-failure";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { pageHeading, useLoadRetry } from "@asym/ui/hooks";
import { ChevronRight, ShieldAlert } from "lucide-react";
import { useRef } from "react";
import type { Ref } from "react";

function workerCount(count: number) {
  return count === 1 ? "1 worker" : `${count} workers`;
}

function WorkersReviewLink({
  count,
  ref,
}: {
  count: number;
  ref: Ref<HTMLAnchorElement>;
}) {
  return (
    <Item
      variant="outline"
      size="sm"
      render={<Link ref={ref} href="/workers?review=unreviewed" />}
    >
      <ItemContent>
        <ItemTitle>
          <ShieldAlert aria-hidden="true" className="size-4 text-warning" />
          Security level unreviewed: {workerCount(count)}
        </ItemTitle>
      </ItemContent>
      <ItemActions>
        <ChevronRight
          aria-hidden="true"
          className="size-4 text-muted-foreground"
        />
      </ItemActions>
    </Item>
  );
}

export function WorkersReviewSummary() {
  const query = useUnreviewedWorkersCount();
  const { data: count, loadError, refreshError } = readKeptLoad(query);
  const hasWorkers = count !== undefined && count > 0;
  const link = useRef<HTMLAnchorElement>(null);

  const { failureView, error, retry, retrying } = useLoadRetry({
    error: loadError ?? refreshError,
    loading: query.fetchStatus !== "idle",
    onRetry: () => query.refetch({ cancelRefetch: false }),
    landing: (from) => link.current ?? pageHeading(from),
  });

  return (
    <>
      {hasWorkers ? <WorkersReviewLink ref={link} count={count} /> : null}
      {error ? (
        <div
          ref={failureView}
          className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
          role="status"
        >
          <span>
            {hasWorkers
              ? "The unreviewed worker count may be out of date."
              : "Couldn't check workers' security levels."}
          </span>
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
      ) : null}
    </>
  );
}
