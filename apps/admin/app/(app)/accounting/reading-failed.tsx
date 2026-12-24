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
  onRetry,
}: {
  title: string;
  old?: boolean;
  quiet?: boolean;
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
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}
