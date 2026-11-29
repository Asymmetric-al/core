"use client";

import { WORKER_RECORD_NOT_SET_UP_MESSAGE } from "@asym/database/worker-record-state";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import { useEffect, useRef, useState } from "react";

export function WorkerRecordNotSetUp({
  focusOnMount = false,
  onRetry,
}: {
  focusOnMount?: boolean;
  onRetry?: () => Promise<unknown> | void;
}) {
  const notice = useRef<HTMLDivElement>(null);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    if (focusOnMount) notice.current?.focus();
  }, [focusOnMount]);
  const retry = async () => {
    if (!onRetry || retrying) return;
    setRetrying(true);
    try {
      await onRetry();
    } finally {
      setRetrying(false);
    }
  };
  return (
    <div
      ref={notice}
      tabIndex={-1}
      className="outline-none"
      data-testid="worker-record-not-set-up"
    >
      <Card>
        <CardContent className="flex flex-col items-start gap-3">
          <p className="text-sm font-medium text-foreground">
            {WORKER_RECORD_NOT_SET_UP_MESSAGE}
          </p>
          {onRetry ? (
            <Button
              variant="outline"
              size="sm"
              disabled={retrying}
              focusableWhenDisabled
              onClick={() => void retry()}
            >
              {retrying ? "Trying again…" : "Try again"}
            </Button>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}

export function WorkerRecordStatus({
  notSetUp,
  quiet = false,
}: {
  notSetUp: boolean;
  quiet?: boolean;
}) {
  return (
    <p role="status" data-testid="worker-record-status" className="sr-only">
      {notSetUp && !quiet ? WORKER_RECORD_NOT_SET_UP_MESSAGE : ""}
    </p>
  );
}
