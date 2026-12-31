"use client";

import {
  ownSupportAccountsAnswerSchema,
  ownSupportEntrySchema,
} from "@asym/api/field-accounts/own-answer";
import { useRoutePathname } from "@asym/auth/tenant-navigation";
import { ownApiFetch } from "@asym/database/own-api";
import { useQuery } from "@tanstack/react-query";

async function readSupport(entryOnly: boolean, signal: AbortSignal) {
  const response = await ownApiFetch("/api/missionary/support", {
    method: "GET",
    signal,
    headers: entryOnly ? { "x-asym-support-view": "entry" } : undefined,
  });

  if (
    response.status === 403 ||
    response.status === 401 ||
    response.status === 404
  ) {
    return { state: "not_found" } as const;
  }

  if (!response.ok) {
    throw new Error("We couldn’t read your support account.");
  }

  const schema = entryOnly
    ? ownSupportEntrySchema
    : ownSupportAccountsAnswerSchema;

  return schema.parse(await response.json());
}

function useSupportRead(enabled: boolean, entryOnly: boolean) {
  const query = useQuery({
    queryKey: entryOnly
      ? ["missionary", "own-support", "entry"]
      : ["missionary", "own-support"],
    queryFn: async ({ signal, client, queryKey }) => {
      try {
        return await readSupport(entryOnly, signal);
      } catch (error) {
        signal.throwIfAborted();
        client.setQueryData(queryKey, null);
        throw error;
      }
    },
    gcTime: 0,
    enabled,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  return {
    data: enabled && !query.isError ? (query.data ?? undefined) : undefined,
    error: query.error,
    isPending: query.isPending,
    isFetching: query.isFetching,
    refetch: query.refetch,
  };
}

export function useOwnSupport({ enabled }: { enabled: boolean }) {
  const read = useSupportRead(enabled, false);

  return {
    ...read,
    data: read.data?.state === "offered" ? undefined : read.data,
  };
}

export function useSupportOffered({ enabled }: { enabled: boolean }) {
  const here = useRoutePathname();
  const { data } = useSupportRead(enabled, here !== "/support");

  return data?.state === "found" || data?.state === "offered";
}
