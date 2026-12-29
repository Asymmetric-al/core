"use client";

import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { createContext, use, useCallback, useEffect, useState } from "react";
import type { ReactNode, RefCallback } from "react";

const ANNOUNCE_AFTER_MS = 500;
const TrackOpening = createContext<RefCallback<HTMLDivElement> | null>(null);

export function OpeningStatus({ children }: { children: ReactNode }) {
  const announce = useStatusAnnouncer();
  const [visible, setVisible] = useState(0);
  const opening = visible > 0;

  const track = useCallback(() => {
    setVisible((count) => count + 1);

    return () => setVisible((count) => count - 1);
  }, []);

  useEffect(() => {
    const load = new AbortController();

    const timer = opening
      ? setTimeout(
          () => announce(DATA_TOOLS_WORDS.loading, load.signal),
          ANNOUNCE_AFTER_MS,
        )
      : undefined;

    return () => {
      clearTimeout(timer);
      load.abort();
    };
  }, [announce, opening]);

  return <TrackOpening value={track}>{children}</TrackOpening>;
}

export function OpeningPage() {
  const track = use(TrackOpening);

  return (
    <div
      ref={track}
      role="status"
      aria-live="off"
      aria-label={DATA_TOOLS_WORDS.loading}
    >
      <Skeleton className="h-40 w-full" />
    </div>
  );
}
