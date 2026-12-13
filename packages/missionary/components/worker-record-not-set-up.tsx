"use client";

import { WORKER_RECORD_NOT_SET_UP_MESSAGE } from "@asym/database/worker-record-state";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import { useEffect, useRef } from "react";

export function WorkerRecordNotSetUp({
  focusOnMount = false,
}: {
  focusOnMount?: boolean;
}) {
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusOnMount) {
      notice.current?.focus();
    }
  }, [focusOnMount]);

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
