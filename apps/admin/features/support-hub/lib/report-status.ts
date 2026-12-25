import * as React from "react";

import type { SupportReadOutcome } from "./api-client";

type ReportReadOutcome = SupportReadOutcome | SupportReadOutcome[];

interface ReportStatus {
  isError?: boolean;
  isStale?: boolean;
  isLoading?: boolean;
  isReady?: boolean;
  refetch?: () => Promise<ReportReadOutcome>;
}

function focusReportStart(root: HTMLElement | null) {
  if (!root) {
    return;
  }

  const target =
    root.querySelector<HTMLElement>(
      "h1, h2, h3, h4, h5, h6, [role='heading']",
    ) ?? root;

  // A heading takes focus only with a tabindex; drop it once focus leaves.
  if (!target.hasAttribute("tabindex")) {
    target.tabIndex = -1;
    target.addEventListener("blur", () => target.removeAttribute("tabindex"), {
      once: true,
    });
  }

  target.focus();
}

// useSupportReport's refetch resolves an array of query results;
// useSupportTeams' resolves a single one.
function isFailedResult(outcome: ReportReadOutcome): boolean {
  if (Array.isArray(outcome)) {
    return outcome.some(isFailedResult);
  }

  return outcome.isError;
}

function refetchFailed(
  result: PromiseSettledResult<ReportReadOutcome>,
): boolean {
  return result.status === "rejected" || isFailedResult(result.value);
}

export function useReportStatus(states: ReportStatus[]) {
  const isError = states.some((state) => state.isError && !state.isStale);
  const isStale = !isError && states.some((state) => state.isStale);

  const isLoading = states.some(
    (state) => state.isLoading || state.isReady === false,
  );

  const rootRef = React.useRef<HTMLDivElement>(null);
  const retryFocusRef = React.useRef(false);
  const [isRetrying, setIsRetrying] = React.useState(false);
  const [failedRetries, setFailedRetries] = React.useState(0);

  const retry = () => {
    if (isRetrying) {
      return;
    }

    const settle = async () => {
      const results = await Promise.allSettled(
        states.flatMap((state) =>
          state.isError && state.refetch ? [state.refetch()] : [],
        ),
      );

      setIsRetrying(false);

      if (!results.some(refetchFailed)) {
        return;
      }

      // Still failing: Try again stays, so a later recovery must not move focus.
      retryFocusRef.current = false;
      setFailedRetries((count) => count + 1);
    };

    retryFocusRef.current = true;
    setIsRetrying(true);
    settle().catch(globalThis.reportError);
  };

  React.useLayoutEffect(() => {
    if (isError || isStale || isLoading || !retryFocusRef.current) {
      return;
    }

    retryFocusRef.current = false;

    // Try again went with the alert; focus the person moved stays where it is.
    if (document.activeElement === document.body) {
      focusReportStart(rootRef.current);
    }
  }, [isError, isLoading, isStale]);

  return {
    isError,
    isStale,
    isLoading,
    isRetrying,
    failedRetries,
    retry,
    rootRef,
  };
}
