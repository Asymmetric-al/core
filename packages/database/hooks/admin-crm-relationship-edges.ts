"use client";

import { ownApiFetch } from "@asym/database/own-api";
import { useQuery } from "@tanstack/react-query";
import { readErrorStatus, useListLoadOptions } from "../load-failure";
import { relationshipPageSchema } from "../types/crm-relationship-edges";

const listKey = ["admin", "crm", "relationship-edges"] as const;

async function readPage(query: string, signal: AbortSignal) {
  const response = await ownApiFetch(
    `/api/admin/crm/relationship-edges?${query}`,
    {
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal,
    },
  );

  if (!response.ok) {
    throw Object.assign(new Error("Could not load relationships."), {
      status: response.status,
    });
  }

  const data = relationshipPageSchema.parse(await response.json());
  const id = new URLSearchParams(query).get("party")?.toLowerCase() ?? null;

  if (
    (data.party?.id ?? null) !== id ||
    data.party?.roles.some((role) => role.party_id !== id) ||
    data.rows.some(
      (row) =>
        id !== null && row.from_party_id !== id && row.to_party_id !== id,
    )
  ) {
    throw new Error("Invalid relationship records.");
  }

  return data;
}

export function useCrmRelationshipEdges(query: string) {
  const result = useQuery({
    ...useListLoadOptions(listKey),
    queryKey: [...listKey, query],
    queryFn: ({ signal }) => readPage(query, signal),
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  return {
    page: result.isError ? undefined : result.data,
    error: result.error,
    status: readErrorStatus(result.error),
    retry: result.refetch,
  };
}
