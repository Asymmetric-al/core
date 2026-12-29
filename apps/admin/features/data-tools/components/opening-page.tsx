"use client";

import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useEffect } from "react";

const ANNOUNCE_AFTER_MS = 300;

export function OpeningPage() {
  const announce = useStatusAnnouncer();

  useEffect(() => {
    const timer = setTimeout(
      () => announce(DATA_TOOLS_WORDS.loading),
      ANNOUNCE_AFTER_MS,
    );

    return () => clearTimeout(timer);
  }, [announce]);

  return (
    <div role="status" aria-live="off" aria-label={DATA_TOOLS_WORDS.loading}>
      <Skeleton className="h-40 w-full" />
    </div>
  );
}
