"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { useCallback } from "react";
import type { RefObject } from "react";

import { ReadingFailed } from "../reading-failed";

export function ShowMore({
  label,
  failure,
  loading,
  onMore,
  countRef,
}: {
  label: string;
  failure?: string;
  loading: boolean;
  onMore: () => void;
  countRef: RefObject<HTMLElement | null>;
}) {
  const keepFocus = useCallback(
    (control: HTMLElement | null) => () => {
      if (control?.contains(document.activeElement)) {
        countRef.current?.focus();
      }
    },
    [countRef],
  );

  return (
    <div key={failure} ref={keepFocus}>
      {failure ? (
        <ReadingFailed title={failure} old loading={loading} onRetry={onMore} />
      ) : (
        <Button
          variant="outline"
          size="sm"
          onClick={onMore}
          disabled={loading}
          focusableWhenDisabled
        >
          {loading ? "Loading…" : label}
        </Button>
      )}
    </div>
  );
}
