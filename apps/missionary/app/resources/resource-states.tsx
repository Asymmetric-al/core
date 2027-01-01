"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { pageHeading, useLoadRetry } from "@asym/ui/hooks";
import { BookOpen } from "lucide-react";
import { useRef } from "react";

interface Load {
  readonly data: unknown;
  readonly error: Error | null;
  readonly isFetching: boolean;
  readonly refetch: () => Promise<{ readonly isError: boolean }>;
}

export function ReadProblem({
  load,
  description,
}: {
  load: Load;
  description?: (error: Error) => string | undefined;
}) {
  const retryButton = useRef<HTMLButtonElement>(null);

  const { failureView, ...loadRetry } = useLoadRetry({
    retryRef: retryButton,
    error: load.error,
    loading: load.isFetching,
    onRetry: load.refetch,
    landing: pageHeading,
  });

  if (!loadRetry.error) {
    return null;
  }

  const shown = load.data !== undefined;

  return (
    <div ref={failureView}>
      <Alert
        key={loadRetry.failedRetries}
        variant={shown ? "warning" : "destructive"}
      >
        <AlertTitle>
          {shown ? "This may be out of date" : "We couldn’t load this"}
        </AlertTitle>
        <AlertDescription>
          <p>
            {description?.(loadRetry.error) ??
              "Check your connection and try again."}
          </p>
          <Button
            ref={retryButton}
            variant="outline"
            size="multiline"
            disabled={loadRetry.retrying}
            focusableWhenDisabled
            onClick={loadRetry.retry}
          >
            {loadRetry.retrying ? "Trying again…" : "Try again"}
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  );
}

export function NothingOffered() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <BookOpen aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>Nothing here right now</EmptyTitle>
        <EmptyDescription>
          When your organization offers a guide or other resources, you’ll find
          them here.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
