"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { useCallback } from "react";
import type { RefObject } from "react";

export function ShowMore({
  label,
  loading,
  onMore,
  countRef,
}: {
  label: string;
  loading: boolean;
  onMore: () => void;
  countRef: RefObject<HTMLElement | null>;
}) {
  const keepFocus = useCallback(
    (button: HTMLElement | null) => () => {
      if (button?.contains(document.activeElement)) {
        countRef.current?.focus();
      }
    },
    [countRef],
  );

  return (
    <div>
      <Button
        ref={keepFocus}
        variant="outline"
        size="sm"
        onClick={onMore}
        disabled={loading}
        focusableWhenDisabled
      >
        {loading ? "Loading…" : label}
      </Button>
    </div>
  );
}
