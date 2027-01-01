"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { focusOn, useFocusHandoff } from "@asym/ui/hooks";
import { CircleAlert, RotateCw } from "lucide-react";
import * as React from "react";

import type { SupportReadOutcome } from "../../lib/api-client";

type SettingsRetry = () => Promise<
  SupportReadOutcome | readonly SupportReadOutcome[]
>;

interface SettingsListStateProps {
  /** What the section holds, in plain words, such as "labels". */
  noun: string;
  isLoading: boolean;
  isError: boolean;
  /**
   * Rows already on hand. They stay visible through a background refresh,
   * even one that fails, so a retry never hides data staff can still use.
   */
  itemCount: number;
  /** Support queries don't retry on their own, so staff retry here. */
  onRetry: SettingsRetry;
  /** The list, or its empty state, once the rows have loaded. */
  children: React.ReactNode;
}

const toHeading = (from: HTMLElement) =>
  focusOn(
    (
      from.closest('[role="region"], section, main') ?? document
    ).querySelector<HTMLElement>("h1, h2, h3"),
  );

function SettingsLoadError({
  noun,
  onRetry,
  ref,
}: {
  noun: string;
  onRetry: SettingsRetry;
  ref: React.Ref<HTMLDivElement>;
}) {
  const [isRetrying, setIsRetrying] = React.useState(false);

  const retry = async () => {
    setIsRetrying(true);

    try {
      await onRetry();
    } finally {
      setIsRetrying(false);
    }
  };

  return (
    <Alert ref={ref} variant="destructive">
      <CircleAlert aria-hidden="true" />
      <AlertTitle>{`Couldn’t load ${noun}`}</AlertTitle>
      <AlertDescription>
        <p>Check your connection, then try again.</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isRetrying}
          focusableWhenDisabled
          onClick={() => {
            retry().catch(globalThis.reportError);
          }}
        >
          <RotateCw data-icon="inline-start" aria-hidden="true" />
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/**
 * Keeps a support settings section honest: placeholders while the first load
 * runs, an error with Try again when it fails, and the list or its empty
 * state only once rows have loaded. A slow or failed load never reads as
 * "nothing here yet".
 */
export function SettingsListState({
  noun,
  isLoading,
  isError,
  itemCount,
  onRetry,
  children,
}: SettingsListStateProps) {
  const failure = useFocusHandoff(toHeading);

  if (itemCount === 0 && isError) {
    return <SettingsLoadError ref={failure} noun={noun} onRetry={onRetry} />;
  }

  if (itemCount === 0 && isLoading) {
    return (
      <div role="status" className="flex flex-col gap-2">
        <span className="sr-only">{`Loading ${noun}…`}</span>
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    );
  }

  return children;
}

/** True when a section has no rows to show because its load failed or runs. */
export function isSettingsListPending(state: {
  isLoading: boolean;
  isError: boolean;
  itemCount: number;
}): boolean {
  return state.itemCount === 0 && (state.isLoading || state.isError);
}
