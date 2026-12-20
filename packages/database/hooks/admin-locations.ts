"use client";

import { useLiveQuery } from "@tanstack/react-db";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import {
  adminLocationsCollection,
  fetchAdminLocationsResponse,
  savedLocationSchema,
} from "../collections/admin-locations";
import { parseJsonResponse } from "../http/parse-json-response";
import {
  getAdminSurfaceQueryKey,
  invalidateAdminSurfaceQuery,
} from "../query-keys";

export type {
  AdminLocation as Location,
  AdminLinkedMissionary as LinkedMissionary,
  AdminLocationLinkedEntities as LinkedEntities,
} from "../collections/admin-locations";

export type LocationType = "missionary" | "project" | "custom" | "partner";

export type LocationStatus = "draft" | "published";

type LocationMutationPayload = {
  id?: string;
  title: string;
  lat: number;
  lng: number;
  type: LocationType;
  linked_id?: string | null;
  summary?: string | null;
  status: LocationStatus;
};

async function invalidateAdminLocationCaches(
  queryClient: QueryClient,
): Promise<void> {
  await Promise.all([
    invalidateAdminSurfaceQuery(queryClient, "locations"),
    invalidateAdminSurfaceQuery(queryClient, "locationLinkedEntities"),
  ]);
}

const emptySubscribe = () => () => undefined;

export function useLocations() {
  // The collection is process-wide and fetches a relative route, so it starts
  // only in the browser: the server and the hydration render both show loading.
  const isHydrated = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );

  const query = useLiveQuery(() =>
    isHydrated ? adminLocationsCollection : null,
  );

  return {
    ...query,
    isLoading: query.isLoading || !query.isEnabled,
    isReady: query.isReady && query.isEnabled,
    refetch: () => adminLocationsCollection.utils.refetch(),
  };
}

export function useLinkedEntities() {
  return useQuery({
    queryKey: getAdminSurfaceQueryKey("locationLinkedEntities"),
    queryFn: async () => (await fetchAdminLocationsResponse()).linkedEntities,
  });
}

export function useUpsertLocation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (location: LocationMutationPayload) => {
      const response = await ownApiFetch("/api/admin/locations", {
        body: JSON.stringify(location),
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        method: "POST",
      });

      return await parseJsonResponse(response, savedLocationSchema);
    },
    onSuccess: () => invalidateAdminLocationCaches(queryClient),
  });
}

export function useDeleteLocation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      const response = await ownApiFetch("/api/admin/locations", {
        body: JSON.stringify({ id }),
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        method: "DELETE",
      });

      await parseJsonResponse(
        response,
        z.looseObject({ success: z.literal(true) }),
      );
    },
    onSuccess: () => invalidateAdminLocationCaches(queryClient),
  });
}
