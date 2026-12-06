"use client";

import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useState } from "react";

import { isIncompleteWrite, isUnknownOutcome } from "./route-answer";

interface ReadQuery {
  dataUpdatedAt: number;
  refetch: () => Promise<{ isSuccess: boolean }>;
}

export function useRereadAfterUnknown(queryKey: QueryKey, query: ReadQuery) {
  const client = useQueryClient();
  const [heldAt, setHeldAt] = useState<number | null>(null);
  const unavailable = heldAt !== null && query.dataUpdatedAt <= heldAt;

  const afterWriteError = (error: Error) => {
    if (!isUnknownOutcome(error) && !isIncompleteWrite(error)) return;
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
