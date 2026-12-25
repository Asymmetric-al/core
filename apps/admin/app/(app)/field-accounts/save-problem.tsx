"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { AlertCircle } from "lucide-react";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export function SaveProblem({
  failure,
  children,
}: {
  failure: Error | null;
  children?: ReactNode;
}) {
  const summary = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (failure) {
      summary.current?.focus();
    }
  }, [failure]);

  return failure ? (
    <Alert ref={summary} tabIndex={-1} variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>
        {isUnknownOutcome(failure)
          ? "It may have been saved"
          : "It wasn’t saved"}
      </AlertTitle>
      <AlertDescription>
        {failure.message}
        {children}
      </AlertDescription>
    </Alert>
  ) : null;
}
