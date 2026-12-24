"use client";

import { runDetached } from "../../_lib/route-guards";

import { ImportRequestError, importBatchQueryKey } from "@asym/database/hooks";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import type { Status } from "@asym/database/types";

export function useImportCommand(
  batchId: string,
  run: (reason: string) => Promise<Status>,
) {
  const queryClient = useQueryClient();
  const inFlightRef = useRef(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const [error, setError] = useState<{
    message: string;
    status?: number;
  } | null>(null);

  async function submit() {
    if (inFlightRef.current) {
      return;
    }

    const trimmed = reason.trim();

    if (trimmed === "") {
      setError({
        message: "Give a reason. It is kept with the import's record.",
      });

      return;
    }

    inFlightRef.current = true;
    setBusy(true);
    setError(null);

    try {
      const next = await run(trimmed);

      const queryKey = importBatchQueryKey(next.batch_id);
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData(queryKey, next);
      setReason("");
    } catch (error_) {
      setError(
        error_ instanceof ImportRequestError
          ? error_
          : { message: "The import could not be changed." },
      );
      runDetached(
        queryClient.invalidateQueries({
          queryKey: importBatchQueryKey(batchId),
        }),
      );
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }

  function reset() {
    setReason("");
    setError(null);
  }

  return { reason, setReason, busy, error, inFlightRef, submit, reset };
}
