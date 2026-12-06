"use client";

import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";

import { isUnknownOutcome } from "./route-answer";

export interface ReadQuery {
  dataUpdatedAt: number;
  refetch: () => Promise<{ isSuccess: boolean }>;
}

export function useRereadAfterUnknown(queryKey: QueryKey, query: ReadQuery) {
  const client = useQueryClient();
  const [heldAt, setHeldAt] = useState<number | null>(null);
  const unavailable = heldAt !== null && query.dataUpdatedAt <= heldAt;

  const afterWriteError = (error: Error) => {
    if (!isUnknownOutcome(error)) return;
    const at = client.getQueryState(queryKey)?.dataUpdatedAt ?? 0;
    setHeldAt(at);
    void query.refetch().then((result) => {
      if (result.isSuccess) {
        setHeldAt((current) => (current === at ? null : current));
      }
    });
  };

  return { unavailable, afterWriteError };
}

export function useHoldUntilNewerRead(readAt: number) {
  const [heldAt, setHeldAt] = useState<number | null>(null);
  const hold = useCallback(() => setHeldAt(readAt), [readAt]);
  return { unavailable: heldAt !== null && readAt <= heldAt, hold };
}

export function useHoldUntilRead(read: () => Promise<boolean>) {
  const holds = useRef(0);
  const [heldAt, setHeldAt] = useState<number | null>(null);

  const reread = useCallback(async () => {
    const startedAt = holds.current;
    const succeeded = await read();
    if (succeeded) {
      setHeldAt((held) => (held !== null && held <= startedAt ? null : held));
    }
    return succeeded;
  }, [read]);

  const afterWriteError = useCallback(
    async (error: unknown) => {
      if (!isUnknownOutcome(error)) return;
      holds.current += 1;
      setHeldAt(holds.current);
      await reread();
    },
    [reread],
  );

  return { unavailable: heldAt !== null, afterWriteError, reread };
}
