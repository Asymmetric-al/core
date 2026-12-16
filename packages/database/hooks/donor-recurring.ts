"use client";

import { ownApiFetch } from "@asym/database/own-api";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";

import { parseJsonResponse } from "../http/parse-json-response";

const root = "/api/donor/recurring";
const key = (donorId: string) => ["donor", "recurring", donorId] as const;

export function useDonorRecurring<T>(
  donorId: string,
  parse: (rows: unknown) => T[],
) {
  return useInfiniteQuery({
    queryKey: key(donorId),
    initialPageParam: null as string | null,
    queryFn: async ({ signal, pageParam }) => {
      const path = pageParam
        ? `${root}?after=${encodeURIComponent(pageParam)}`
        : root;

      const response = await ownApiFetch(path, { signal, cache: "no-store" });

      const { commitments, nextCursor } = await parseJsonResponse<{
        commitments: unknown;
        nextCursor: string | null;
      }>(response);

      return { gifts: parse(commitments), nextCursor };
    },
    getNextPageParam: (page) => page.nextCursor,
    select: (data) => data.pages.flatMap((page) => page.gifts),
    retry: false,
  });
}

type MonthlyChange = {
  action:
    | "amount"
    | "cancel"
    | "payment-method/setup"
    | "payment-method/confirm";
  body: Record<string, unknown>;
};

export function useMonthlyChange(donorId: string, groupId: string) {
  const client = useQueryClient();

  return useMutation({
    mutationFn: async ({ action, body }: MonthlyChange) => {
      const response = await ownApiFetch(
        `${root}/${encodeURIComponent(groupId)}/${action}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );

      return await parseJsonResponse<unknown>(response);
    },
    onSuccess: async (_, input) => {
      if (input.action !== "payment-method/setup") {
        await client.invalidateQueries({ queryKey: key(donorId) });
      }
    },
    retry: false,
  });
}
