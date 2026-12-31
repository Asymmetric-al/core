"use client";

import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ownApiFetch } from "@asym/database/own-api";
import { readErrorText } from "../http/parse-json-response";
import { useListLoadOptions } from "../load-failure";
import { partyFacetsSchema, partyPageSchema } from "../types/crm-parties";
import type {
  PartyFilters,
  PartyScope,
  PartySort,
  PartyListRow,
  PartyListResponse,
} from "../types/crm-parties";
import { ADMIN_CRM_RECORDS_QUERY_KEY } from "./admin-crm-detail";
import { crmKeysetPagePath, useCrmKeysetList } from "./crm-keyset-list";

export interface PartyListQuery {
  scope: PartyScope;
  sort: PartySort;
  filters: PartyFilters;
  search: string;
  after: string | null;
}

async function readParties<T>(
  schema: z.ZodType<T>,
  path: string,
  signal: AbortSignal,
): Promise<T> {
  const response = await ownApiFetch(`/api/admin/crm/parties${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal,
  });

  if (!response.ok) {
    throw Object.assign(
      new Error(
        await readErrorText(
          response,
          `Failed to load CRM records (${response.status})`,
        ),
      ),
      { status: response.status },
    );
  }

  return schema.parse(await response.json());
}

function displayError(error: Error | null) {
  return error instanceof SyntaxError || error instanceof z.ZodError
    ? new Error("We couldn’t read the records. Try again.", { cause: error })
    : error;
}

export function useCrmPartyFacets(scope: PartyScope) {
  return useQuery({
    ...useListLoadOptions(ADMIN_CRM_RECORDS_QUERY_KEY),
    queryKey: [...ADMIN_CRM_RECORDS_QUERY_KEY, "facets", scope],
    queryFn: async ({ signal }) =>
      await readParties(partyFacetsSchema, `/facets?scope=${scope}`, signal),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
}

const partyListKey = (query: PartyListQuery) =>
  [...ADMIN_CRM_RECORDS_QUERY_KEY, "listing", query] as const;

export function useCrmParties(
  query: PartyListQuery,
  earlier: (string | null)[] = [],
) {
  return useCrmKeysetList<PartyListRow, PartyListResponse>({
    rootKey: ADMIN_CRM_RECORDS_QUERY_KEY,
    queryKey: partyListKey(query),
    after: query.after,
    earlier,
    pathFor: (cursor) => crmKeysetPagePath(query, cursor),
    fetchPage: async (path, signal) =>
      await readParties(partyPageSchema, path, signal),
    formatError: displayError,
  });
}
