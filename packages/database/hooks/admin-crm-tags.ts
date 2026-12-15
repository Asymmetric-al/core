"use client";

import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

export const ADMIN_CRM_TAG_OPTIONS_QUERY_KEY = [
  "admin-crm-tag-options",
] as const;

const tagOptionsSchema = z.object({
  tags: z.array(z.string().nullable().catch(null)).catch([]),
});

async function fetchAdminCrmTagOptions(
  signal?: AbortSignal,
): Promise<string[]> {
  const response = await ownApiFetch("/api/admin/crm/tags", {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
    signal,
  });

  if (!response.ok) {
    throw new Error(`Failed to load CRM tags (${response.status})`);
  }

  const { tags } = tagOptionsSchema.parse(await response.json());

  return tags.filter((tag) => tag !== null);
}

/**
 * Every tag in use across the tenant's CRM records, for the Tag filter. The
 * grid loads records a page at a time, so loaded rows alone miss tags on
 * records further down. Cached for five minutes; a failed load leaves the
 * filter with the tags on the loaded rows.
 */
export function useAdminCrmTagOptions() {
  return useQuery({
    queryKey: ADMIN_CRM_TAG_OPTIONS_QUERY_KEY,
    queryFn: ({ signal }) => fetchAdminCrmTagOptions(signal),
    staleTime: 5 * 60 * 1000,
  });
}
