"use client";

import { readKeptLoad, useListLoadOptions } from "@asym/database/load-failure";
import type { QueryKey, UseQueryResult } from "@tanstack/react-query";

import { supportApiQueryDefaults } from "../lib/api-client";

const NO_RETRIES = 0;

export function useSupportReadOptions(baseKey: QueryKey) {
  return {
    ...supportApiQueryDefaults,
    ...useListLoadOptions(baseKey, NO_RETRIES),
  };
}

export function readSupportLoad<T>(query: UseQueryResult<T>) {
  const { data, refreshError } = readKeptLoad(query);

  return {
    data,
    isLoading: query.isLoading,
    isReady: data !== undefined,
    isError: query.isError,
    isStale: refreshError !== null,
    refetch: query.refetch,
  };
}

export function readTruncatedAt(
  answer: { truncated?: boolean; limit?: number } | undefined,
): number | null {
  return answer?.truncated ? (answer.limit ?? null) : null;
}
