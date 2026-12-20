"use client";

import { Badge } from "@asym/ui/components/shadcn/badge";
import { useConfig, useLocale } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import { formatAdminURL } from "payload/shared";
import { createContext, useContext } from "react";
import { z } from "zod";

import type { PagePublicationState } from "@asym/api/cms/publish/page-publication";

const PAGE_PUBLICATION_BATCH = 100;

const PAGE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PagePublication = {
  status: "loading" | "ready" | "unavailable";
  states: Readonly<Record<string, PagePublicationState>>;
};

const PAGE_PUBLICATION_STATES = [
  "editors_only",
  "public",
  "shared_by_link",
  "older_version_public",
  "withdrawn",
  "withdrawn_automatically",
] as const satisfies readonly PagePublicationState[];

const pagePublicationResponse = z.object({
  states: z.record(z.string(), z.enum(PAGE_PUBLICATION_STATES)),
});

const BADGES = {
  editors_only: { label: "Editors only", variant: "info" },
  public: { label: "Public", variant: "success" },
  shared_by_link: { label: "Shared by link", variant: "success" },
  older_version_public: { label: "Older version public", variant: "warning" },
  withdrawn: { label: "Withdrawn", variant: "info" },
  withdrawn_automatically: {
    label: "Withdrawn automatically",
    variant: "warning",
  },
} as const satisfies Record<
  PagePublicationState,
  { label: string; variant: "info" | "success" | "warning" }
>;

export const PagePublicationContext = createContext<PagePublication | null>(
  null,
);

export function usePagePublication(ids: readonly string[]): PagePublication {
  const {
    config: {
      routes: { api },
    },
  } = useConfig();

  const locale = useLocale()?.code || "en";

  const pageIds = [
    ...new Set(
      ids.flatMap((id) => (PAGE_ID.test(id) ? [id.toLowerCase()] : [])),
    ),
  ].sort((first, second) => first.localeCompare(second));

  const query = useQuery({
    queryKey: ["web-studio", "page-publication", api, locale, pageIds],
    enabled: pageIds.length > 0,
    staleTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const batches = await Promise.all(
        Array.from(
          { length: Math.ceil(pageIds.length / PAGE_PUBLICATION_BATCH) },
          async (_, index) => {
            const params = new URLSearchParams({
              ids: pageIds
                .slice(
                  index * PAGE_PUBLICATION_BATCH,
                  (index + 1) * PAGE_PUBLICATION_BATCH,
                )
                .join(","),
              locale,
            });

            const response = await fetch(
              formatAdminURL({
                apiRoute: api,
                path: `/web-studio/page-publication?${params}`,
              }),
              { cache: "no-store", credentials: "include", signal },
            );

            if (!response.ok) {
              throw new Error("The publication state request failed.");
            }

            return pagePublicationResponse.parse(await response.json()).states;
          },
        ),
      );

      return Object.fromEntries(
        batches.flatMap((states) => Object.entries(states)),
      );
    },
  });

  if (query.isError) {
    return { status: "unavailable", states: {} };
  }

  return query.data
    ? { status: "ready", states: query.data }
    : { status: pageIds.length > 0 ? "loading" : "ready", states: {} };
}

export function PagePublicationBadge({ id }: { id: string }) {
  const publication = useContext(PagePublicationContext);

  if (publication?.status === "unavailable") {
    return <Badge variant="outline">Status unavailable</Badge>;
  }

  const state = publication?.states[id.toLowerCase()];

  if (!state) {
    return null;
  }

  const badge = BADGES[state];

  return <Badge variant={badge.variant}>{badge.label}</Badge>;
}
