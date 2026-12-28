"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertTriangle } from "lucide-react";

import type { UnconfirmedWrite } from "./use-reread-after-unknown";

export const READ_FAILED_TOO =
  "What is stored couldn’t be read either, so the change is still not confirmed.";

export const NOT_CONFIRMED = "Not confirmed";

type ReadAction =
  | { onReadAgain: (() => void) | undefined; readLabel: string }
  | { onReadAgain?: never; readLabel?: never };

export function UnconfirmedWriteAlert({
  title,
  write,
  readFailed,
  onReadAgain,
  readLabel,
}: {
  title: string;
  write: UnconfirmedWrite | undefined;
  readFailed: boolean;
} & ReadAction) {
  if (!write) {
    return null;
  }

  return (
    <Alert variant="destructive">
      <AlertTriangle aria-hidden="true" className="size-4" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{write.readExplanation ?? write.message}</p>
        {readFailed ? <p>{READ_FAILED_TOO}</p> : null}
        {readFailed && onReadAgain ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onReadAgain}
          >
            {readLabel}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
