"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ownApiFetch } from "@asym/database/own-api";

import { readErrorText } from "../http/parse-json-response";

import { ADMIN_CRM_TABLE_PREFERENCES_QUERY_KEY } from "./admin-crm-table-preferences";
import {
  crmNamedViewResultSchema,
  crmNamedViewsResponseSchema,
  crmNamedViewWriteResultSchema,
} from "./crm-table-preference-schemas";

import type {
  CrmNamedViewsResponse,
  CrmViewSettingsLayer,
} from "@asym/database/types";

export const ADMIN_CRM_NAMED_VIEWS_QUERY_KEY = [
  "admin",
  "crm",
  "named-views",
] as const;

async function fetchCrmNamedViews({
  tableId,
  signal,
}: {
  tableId: string;
  signal: AbortSignal;
}): Promise<CrmNamedViewsResponse> {
  const params = new URLSearchParams({ tableId });

  const response = await ownApiFetch(
    `/api/admin/crm/table-preferences/views?${params}`,
    {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      signal,
    },
  );

  if (!response.ok) {
    throw new Error(
      await readErrorText(
        response,
        `Failed to load named views (${response.status})`,
      ),
    );
  }

  return crmNamedViewsResponseSchema.parse(await response.json());
}

export function isCrmNamedViewsQueryEnabled(tableId: string): boolean {
  return tableId !== "";
}

export function useCrmNamedViews(tableId: string) {
  return useQuery({
    enabled: isCrmNamedViewsQueryEnabled(tableId),
    queryFn: ({ signal }) => fetchCrmNamedViews({ tableId, signal }),
    queryKey: [...ADMIN_CRM_NAMED_VIEWS_QUERY_KEY, tableId],
    refetchOnWindowFocus: false,
    staleTime: 60_000,
  });
}

interface CrmNamedViewCreateInput {
  name: string;
  isDefault?: boolean;
  pinnedActionId?: string | null;
  columns?: CrmViewSettingsLayer["columns"];
  filtersSort?: CrmViewSettingsLayer["filtersSort"];
}

export interface CrmNamedViewUpdateInput {
  viewId: string;
  name?: string;
  isDefault?: boolean;
  pinnedActionId?: string | null;
  columns?: CrmViewSettingsLayer["columns"];
  filtersSort?: CrmViewSettingsLayer["filtersSort"];
}

interface CrmNamedViewDeleteInput {
  viewId: string;
  nextDefaultViewId?: string | null;
}

function useInvalidateNamedViews(tableId: string) {
  const queryClient = useQueryClient();

  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: [...ADMIN_CRM_NAMED_VIEWS_QUERY_KEY, tableId],
      }),
      queryClient.invalidateQueries({
        queryKey: [...ADMIN_CRM_TABLE_PREFERENCES_QUERY_KEY, tableId],
      }),
    ]);
  };
}

export function useCreateCrmNamedView(tableId: string) {
  const invalidate = useInvalidateNamedViews(tableId);

  return useMutation({
    mutationFn: async (input: CrmNamedViewCreateInput) => {
      const response = await ownApiFetch(
        "/api/admin/crm/table-preferences/views",
        {
          body: JSON.stringify({ tableId, ...input }),
          credentials: "same-origin",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          method: "POST",
        },
      );

      if (!response.ok) {
        throw new Error(
          await readErrorText(
            response,
            `Failed to save the named view (${response.status})`,
          ),
        );
      }

      return crmNamedViewResultSchema.parse(await response.json());
    },
    onSettled: invalidate,
  });
}

export function useUpdateCrmNamedView(tableId: string) {
  const invalidate = useInvalidateNamedViews(tableId);

  return useMutation({
    mutationFn: async ({ viewId, ...input }: CrmNamedViewUpdateInput) => {
      const response = await ownApiFetch(
        `/api/admin/crm/table-preferences/views/${viewId}`,
        {
          body: JSON.stringify({ tableId, ...input }),
          credentials: "same-origin",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          method: "PUT",
        },
      );

      if (!response.ok) {
        throw new Error(
          await readErrorText(
            response,
            `Failed to update the named view (${response.status})`,
          ),
        );
      }

      return crmNamedViewWriteResultSchema.parse(await response.json());
    },
    onSettled: invalidate,
  });
}

export function useDeleteCrmNamedView(tableId: string) {
  const invalidate = useInvalidateNamedViews(tableId);

  return useMutation({
    mutationFn: async (input: CrmNamedViewDeleteInput) => {
      const params = new URLSearchParams({ tableId });

      if (input.nextDefaultViewId) {
        params.set("nextDefaultViewId", input.nextDefaultViewId);
      }

      const response = await ownApiFetch(
        `/api/admin/crm/table-preferences/views/${input.viewId}?${params}`,
        {
          credentials: "same-origin",
          headers: { Accept: "application/json" },
          method: "DELETE",
        },
      );

      if (!response.ok) {
        throw new Error(
          await readErrorText(
            response,
            `Failed to delete the named view (${response.status})`,
          ),
        );
      }

      return crmNamedViewWriteResultSchema.parse(await response.json());
    },
    onSettled: invalidate,
  });
}
