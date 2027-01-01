"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertCircle } from "lucide-react";

export function ReadingFailed({
  title,
  old = false,
  quiet = false,
  loading = false,
  onRetry,
}: {
  title: string;
  old?: boolean;
  quiet?: boolean;
  loading?: boolean;
  onRetry: () => void;
}) {
  return (
    <Alert
      variant={old ? "warning" : "destructive"}
      role={quiet ? "note" : "alert"}
    >
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onRetry}
          disabled={loading}
          focusableWhenDisabled
        >
          {loading ? "Loading…" : "Try again"}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

export const STILL_THE_LAST = "That couldn’t load. This is what you saw before";
