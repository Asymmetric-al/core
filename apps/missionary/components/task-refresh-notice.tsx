"use client";

import type { useTasks } from "@asym/lib/hooks/use-tasks";
import { Button } from "@asym/ui/components/shadcn/button";
import { pageHeading, useLoadRetry } from "@asym/ui/hooks";
import { AlertCircle } from "lucide-react";
import { useCallback, useRef } from "react";
import type { RefObject } from "react";

export function TaskRefreshNotice({
  source,
  landingRef,
}: {
  source: Pick<
    ReturnType<typeof useTasks>,
    "refresh" | "refreshError" | "refreshPending"
  >;
  landingRef?: RefObject<HTMLElement | null>;
}) {
  const retryRef = useRef<HTMLButtonElement>(null);

  const landing = useCallback(
    (from: HTMLElement | null) => landingRef?.current ?? pageHeading(from),
    [landingRef],
  );

  const { error, retry, retrying, failureView, failedRetries } = useLoadRetry({
    error: source.refreshError,
    loading: source.refreshPending,
    onRetry: () => source.refresh("join"),
    landing,
    retryRef,
  });

  if (!error) {
    return null;
  }

  return (
    <div
      ref={failureView}
      role="status"
      className="flex flex-wrap items-center gap-3 rounded-md border border-dashed p-3 text-sm text-muted-foreground"
    >
      <AlertCircle
        aria-hidden="true"
        className="size-4 shrink-0 text-destructive"
      />
      <p key={failedRetries} className="flex-1">
        These are your last loaded tasks. They may be out of date.
      </p>
      <Button
        ref={retryRef}
        variant="outline"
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
