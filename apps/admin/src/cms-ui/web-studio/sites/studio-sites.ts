"use client";

import { useListLoadOptions } from "@asym/database/load-failure";
import { useConfig } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

const studioSitesResponseSchema = z.object({
  sites: z.array(z.object({ id: z.string().min(1), label: z.string().min(1) })),
});

export type StudioSite = z.infer<
  typeof studioSitesResponseSchema
>["sites"][number];

const SITES_ERROR = "Websites didn't load. Try again.";

export async function fetchStudioSites({
  apiURL,
  fetcher,
  signal,
}: {
  apiURL: string;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
}): Promise<StudioSite[]> {
  const url = `${apiURL}/web-studio/sites`;
  const init: RequestInit = { credentials: "include", signal };
  let res: Response;

  try {
    res = await (fetcher ? fetcher(url, init) : fetch(url, init));
  } catch (error) {
    throw new Error(SITES_ERROR, { cause: error });
  }

  if (!res.ok) {
    throw Object.assign(new Error(SITES_ERROR), { status: res.status });
  }

  let body: unknown;

  try {
    body = await res.json();
  } catch (error) {
    throw new Error(SITES_ERROR, { cause: error });
  }

  const parsed = studioSitesResponseSchema.safeParse(body);

  if (!parsed.success) {
    throw new Error(SITES_ERROR, { cause: parsed.error });
  }

  return parsed.data.sites;
}

export function useStudioSites() {
  const {
    config: { routes, serverURL },
  } = useConfig();

  const apiURL = `${serverURL}${routes.api}`;

  return useQuery({
    ...useListLoadOptions(["web-studio", "sites"]),
    queryKey: ["web-studio", "sites", apiURL],
    queryFn: ({ signal }) => fetchStudioSites({ apiURL, signal }),
  });
}
