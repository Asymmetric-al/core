"use client";

import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import * as React from "react";

import type {
  LoadedConversations,
  UnassignedConversations,
} from "../hooks/use-unassigned-conversations";

const howMany = ({ loaded, total }: LoadedConversations) =>
  `${loaded} of ${Math.max(loaded, total)} conversations loaded`;

export function LoadMoreConversations({
  list,
}: {
  list: UnassignedConversations;
}) {
  const announce = useStatusAnnouncer();
  const countRef = React.useRef<HTMLParagraphElement>(null);

  const keepFocus = React.useCallback(
    (button: HTMLButtonElement | null) => () => {
      if (button?.contains(document.activeElement)) {
        countRef.current?.focus();
      }
    },
    [],
  );

  if (!list.isPaged || !list.counts) {
    return null;
  }

  const loadMore = async () => {
    const progress = await list.loadMore();

    if (progress) {
      announce(howMany(progress));
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p
        ref={countRef}
        tabIndex={-1}
        className="text-sm text-muted-foreground tabular-nums outline-none"
      >
        {howMany({ loaded: list.data.length, total: list.counts.total })}
      </p>
      {list.hasMore ? (
        <Button
          ref={keepFocus}
          type="button"
          variant="outline"
          size="sm"
          disabled={list.isFetching}
          focusableWhenDisabled
          onClick={() => {
            loadMore().catch(globalThis.reportError);
          }}
        >
          {list.isLoadingMore ? "Loading…" : "Load more conversations"}
        </Button>
      ) : null}
      {list.loadMoreFailed ? (
        <p role="alert" className="text-sm text-destructive">
          Couldn’t load more conversations. Try again.
        </p>
      ) : null}
    </div>
  );
}
