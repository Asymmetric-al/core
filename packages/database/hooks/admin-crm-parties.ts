"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import { z } from "zod";
import { ownApiFetch } from "@asym/database/own-api";
import { runDetached } from "../detached";
import { readErrorText } from "../http/parse-json-response";
import { readRefusalKind, useListLoadOptions } from "../load-failure";
import { readPartyKindAnswer } from "../types/crm-party-kind";
import { jsonValueSchema } from "../types/json";
import type { PartyKindRequest } from "../types/crm-party-kind";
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
import type { CrmKeysetPagePosition } from "./crm-keyset-list";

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

export function useSetCrmPartyKind() {
  const client = useQueryClient();

  return useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: async ({
      input,
    }: {
      input: PartyKindRequest;
      query: PartyListQuery;
    }) => {
      const response = await ownApiFetch("/api/admin/crm/parties/kind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });

      if (!response.ok) {
        throw Object.assign(new Error("Could not record the kind."), {
          status: response.status,
        });
      }

      return readPartyKindAnswer(
        jsonValueSchema.parse(await response.json()),
        input.partyIds,
      );
    },
    onSuccess: async ({ records }, { query }) => {
      const completed = new Set(
        records
          .filter(({ outcome }) => outcome !== "refused")
          .map(({ partyId }) => partyId),
      );

      const queryKey = partyListKey(query);

      const { queryHash: currentHash } = client.defaultQueryOptions({
        queryKey,
      });

      await client.cancelQueries({ queryKey, exact: true });

      const remaining = client.setQueryData<
        InfiniteData<PartyListResponse, CrmKeysetPagePosition>
      >(
        queryKey,
        (data) =>
          data && {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              rows: page.rows.filter(({ id }) => !completed.has(id)),
            })),
          },
      );

      await client.invalidateQueries({
        queryKey,
        exact: true,
        refetchType: "none",
      });

      runDetached(
        client.invalidateQueries({
          queryKey: ADMIN_CRM_RECORDS_QUERY_KEY,
          predicate: (entry) => entry.queryHash !== currentHash,
          refetchType: "active",
        }),
      );

      if (
        !remaining ||
        remaining.pages.length === 0 ||
        (remaining.pages.at(-1)?.hasMore &&
          remaining.pages.every((page) => !page.rows.length))
      ) {
        runDetached(
          client.refetchQueries({ queryKey, exact: true, type: "active" }),
        );
      }
    },
    onError: (error) => {
      if (error instanceof Error && readRefusalKind(error) === null) {
        runDetached(
          client.invalidateQueries({
            queryKey: ADMIN_CRM_RECORDS_QUERY_KEY,
            refetchType: "active",
          }),
        );
      }
    },
  });
}
