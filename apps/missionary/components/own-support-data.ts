"use client";

import { ownSupportAccountsAnswerSchema } from "@asym/api/field-accounts/own-answer";
import { useQuery } from "@tanstack/react-query";

import { readAnswer } from "./starting-guide-data";

export function useOwnSupport({ enabled }: { enabled: boolean }) {
  return useQuery({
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
}

export function useSupportOffered({ enabled }: { enabled: boolean }) {
  return useOwnSupport({ enabled }).data?.state === "found";
}
