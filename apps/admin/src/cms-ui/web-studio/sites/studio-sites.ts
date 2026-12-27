"use client";

import { useConfig } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

const studioSitesResponseSchema = z.object({
  sites: z.array(z.object({ id: z.string().min(1), label: z.string().min(1) })),
});

export type StudioSite = z.infer<
  typeof studioSitesResponseSchema
>["sites"][number];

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
  const res = await (fetcher ? fetcher(url, init) : fetch(url, init));

  if (!res.ok) {
    throw new Error("Sites didn't load. Try again.");
  }

  return studioSitesResponseSchema.parse(await res.json()).sites;
}

export function useStudioSites() {
  const {
    config: { routes, serverURL },
  } = useConfig();

  const apiURL = `${serverURL}${routes.api}`;

  return useQuery({
    queryKey: ["web-studio", "sites", apiURL],
    queryFn: ({ signal }) => fetchStudioSites({ apiURL, signal }),
  });
}
