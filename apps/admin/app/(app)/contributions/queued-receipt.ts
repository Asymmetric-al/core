"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";

import { runDetached } from "../_lib/route-guards";
import { contributionDetailQueryKey } from "./contribution-detail-query";

import type { ViewerProjectedContributionDetail } from "@asym/api/admin/contribution-operations";

export const RECEIPT_QUEUED_MESSAGE =
  "Receipt queued. Its delivery status shows on the gift once the email goes out.";

export const QUEUED_RECEIPT_REFETCH_MS = 3000;

export const QUEUED_RECEIPT_REFETCH_TRIES = 10;

export function receiptReplayMessage(current?: {
  state: string | null;
  factsVersion: number | null;
}) {
  const message = "Receipt request already recorded.";

  if (!current?.state) {
    return message;
  }

  const version =
    (current.factsVersion ?? 0) > 0 ? ` v${current.factsVersion}` : "";

  return `${message} Current receipt${version} is ${current.state.replaceAll("_", " ")}.`;
}

interface QueuedReceiptWatch {
  contributionId: string;
  since: string | null;
  tries: number;
}

function deliverySettled(
  detail: ViewerProjectedContributionDetail | undefined,
  since: string | null,
): boolean {
  const attempt = detail?.receiptAttempt ?? null;

  return Boolean(
    attempt &&
    attempt.id !== since &&
    attempt.status !== "pending" &&
    attempt.status !== "submitting",
  );
}

export function useQueuedReceiptRefetch() {
  const queryClient = useQueryClient();
  const [watch, setWatch] = useState<QueuedReceiptWatch | null>(null);

  useEffect(() => {
    let cancelRefetch: (() => void) | undefined;

    if (watch) {
      const queryKey = contributionDetailQueryKey(watch.contributionId);

      const timer = setTimeout(() => {
        runDetached(
          queryClient.refetchQueries({ queryKey, exact: true }).finally(() => {
            const tries = watch.tries + 1;

            const done =
              tries >= QUEUED_RECEIPT_REFETCH_TRIES ||
              deliverySettled(
                queryClient.getQueryData<ViewerProjectedContributionDetail>(
                  queryKey,
                ),
                watch.since,
              );

            setWatch((current) => {
              if (current !== watch) {
                return current;
              }

              return done ? null : { ...watch, tries };
            });
          }),
        );
      }, QUEUED_RECEIPT_REFETCH_MS);

      cancelRefetch = () => clearTimeout(timer);
    }

    return cancelRefetch;
  }, [queryClient, watch]);

  return useCallback((contributionId: string, since: string | null) => {
    setWatch({ contributionId, since, tries: 0 });
  }, []);
}
