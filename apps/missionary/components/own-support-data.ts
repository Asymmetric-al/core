"use client";

import { ownSupportAccountsAnswerSchema } from "@asym/api/field-accounts/own-answer";
import { useQuery } from "@tanstack/react-query";

import { readAnswer } from "./starting-guide-data";

export function useOwnSupport({ enabled }: { enabled: boolean }) {
  const query = useQuery({
    queryKey: ["missionary", "own-support"],
    queryFn: async ({ signal }) =>
      await readAnswer(
        "/api/missionary/support",
        ownSupportAccountsAnswerSchema,
        signal,
      ),
    enabled,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  const checking = query.fetchStatus !== "idle";

  return {
    data: enabled && query.isSuccess && !checking ? query.data : undefined,
    error: query.error,
    isFetching: query.isFetching,
    isPending: query.isPending || checking,
    refetch: query.refetch,
  };
}

export function useSupportOffered({ enabled }: { enabled: boolean }) {
  const state = useOwnSupport({ enabled }).data?.state;

  return state === "found" || state === "multiple";
}
