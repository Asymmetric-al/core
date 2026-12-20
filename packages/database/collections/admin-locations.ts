"use client";

import { createCollection } from "@tanstack/db";
import { queryCollectionOptions } from "@tanstack/query-db-collection";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { parseJsonResponse } from "../http/parse-json-response";
import { getQueryClient } from "../providers/query-client";
import { adminSurfaceQueryKeys } from "../query-keys";

// Route-backed collection: `/api/admin/locations` reads the location rows and
// assembles their linked entities on the server.
const linkedMissionarySchema = z.looseObject({
  id: z.string().min(1),
  full_name: z.string().nullable(),
});

const linkedEntitiesSchema = z.looseObject({
  missionaries: z.array(linkedMissionarySchema),
  projects: z.array(z.unknown()),
});

const locationSchema = z.object({
  id: z.guid(),
  tenant_id: z.string().min(1),
  title: z.string(),
  lat: z.number(),
  lng: z.number(),
  type: z.string().nullable(),
  linked_id: z.string().nullable(),
  summary: z.string().nullable(),
  image_public_id: z.string().nullable(),
  status: z.string().nullable(),
  sort_key: z.number().nullable(),
  created_at: z.string().min(1).nullable(),
  updated_at: z.string().min(1).nullable(),
});

export type AdminLocation = z.infer<typeof locationSchema>;

export type AdminLinkedMissionary = z.infer<typeof linkedMissionarySchema>;

export type AdminLocationLinkedEntities = z.infer<typeof linkedEntitiesSchema>;

const locationResponseSchema = z.looseObject(locationSchema.shape);

const locationsResponseSchema = z.looseObject({
  locations: z.array(locationResponseSchema),
  linkedEntities: linkedEntitiesSchema,
});

export const savedLocationSchema = z.looseObject({
  location: locationResponseSchema,
});

type AdminLocationsResponse = {
  locations: AdminLocation[];
  linkedEntities: AdminLocationLinkedEntities;
};

export async function fetchAdminLocationsResponse(): Promise<AdminLocationsResponse> {
  const response = await ownApiFetch("/api/admin/locations", {
    cache: "no-store",
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
    },
  });

  return await parseJsonResponse(response, locationsResponseSchema);
}

export const adminLocationsCollection = createCollection(
  queryCollectionOptions({
    id: "admin_locations",
    queryKey: [...adminSurfaceQueryKeys.locations],
    queryClient: getQueryClient(),
    schema: locationSchema,
    getKey: (item) => item.id,
    queryFn: async () => (await fetchAdminLocationsResponse()).locations,
  }),
);
