"use client";

import { retryClientAuthState } from "@asym/auth/client-session";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import { pageHeading, useLoadRetry } from "@asym/ui/hooks";
import { useRef } from "react";

export function SessionReadFailure({ subject }: { subject: string }) {
  const retryButton = useRef<HTMLButtonElement>(null);

  const { failureView, ...loadRetry } = useLoadRetry({
    retryRef: retryButton,
    error: true,
    loading: false,
    onRetry: retryClientAuthState,
    landing: pageHeading,
  });

  return (
    <Card ref={failureView}>
      <CardContent className="flex flex-col items-start gap-3">
        <p
          key={loadRetry.failedRetries}
          role="alert"
          className="text-sm font-medium text-foreground"
        >
          We couldn’t load {subject}.
        </p>
        <Button
          ref={retryButton}
          variant="outline"
          size="sm"
          disabled={loadRetry.retrying}
          focusableWhenDisabled
          onClick={loadRetry.retry}
        >
          {loadRetry.retrying ? "Trying again…" : "Try again"}
        </Button>
      </CardContent>
    </Card>
  );
}

export function SessionUnavailable({
  readFailed,
  subject,
  notice,
}: {
  readFailed: boolean;
  subject: string;
  notice: string;
}) {
  return readFailed ? (
    <SessionReadFailure subject={subject} />
  ) : (
    <p role="status">{notice}</p>
  );
}
