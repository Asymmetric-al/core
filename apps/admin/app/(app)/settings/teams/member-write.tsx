"use client";

import { Button } from "@asym/ui/components/shadcn/button";

import { READ_FAILED_TOO } from "@/features/mission-control/unconfirmed-write-alert";
import type { UnconfirmedWrite } from "@/features/mission-control/use-reread-after-unknown";

export interface AfterUnknownWrite {
  held: UnconfirmedWrite | undefined;
  readFailed: boolean;
  onReadAgain: () => void;
  onUnknown: (error: Error, thing?: string) => void;
}

export function ReadAfterWriteFailed({
  readFailed,
  onReadAgain,
}: Pick<AfterUnknownWrite, "readFailed" | "onReadAgain">) {
  if (!readFailed) {
    return null;
  }

  return (
    <>
      <p>{READ_FAILED_TOO}</p>
      <Button type="button" variant="outline" size="sm" onClick={onReadAgain}>
        Read again
      </Button>
    </>
  );
}

export function writeFailure(cause: unknown, fallback: string): Error {
  return cause instanceof Error ? cause : new Error(fallback);
}
