"use client";

import { RECONCILIATION_PAGE } from "@asym/api/admin/accounting/reconciliation-answer";
import { Button } from "@asym/ui/components/shadcn/button";

import { pageWords } from "./reconciliation-words";

export function Pages({
  what,
  offset,
  shown,
  total,
  changing = false,
  onOffset,
}: {
  what: string;
  offset: number;
  shown: number;
  total: number;
  changing?: boolean;
  onOffset: (offset: number) => void;
}) {
  const words = pageWords(offset, shown, total);

  return words === null ? null : (
    <div
      role="group"
      aria-label={`Pages of ${what}`}
      className="flex flex-wrap items-center gap-2"
    >
      <Button
        variant="outline"
        size="sm"
        disabled={changing || offset === 0}
        focusableWhenDisabled
        onClick={() => onOffset(Math.max(0, offset - RECONCILIATION_PAGE))}
      >
        Earlier
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={changing || offset + shown >= total}
        focusableWhenDisabled
        onClick={() => onOffset(offset + RECONCILIATION_PAGE)}
      >
        Later
      </Button>
      <p role="status" className="text-sm text-muted-foreground tabular-nums">
        {words}
      </p>
    </div>
  );
}
