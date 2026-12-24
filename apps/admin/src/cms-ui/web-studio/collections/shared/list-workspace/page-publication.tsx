"use client";

import { useConfig, useLocale } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import { formatAdminURL } from "payload/shared";
import { createContext, useContext } from "react";
import { z } from "zod";

import { PagePublicationStateBadge } from "../page-publication-badge";

import type { PagePublicationAnswer } from "../../../../../cms/page-publication";
import type {
  PagePublicationState,
  PageVisibility,
} from "@asym/api/cms/publish/page-publication";
import type { PropsWithChildren } from "react";

export const PAGE_PUBLICATION_QUERY_KEY = [
  "web-studio",
  "page-publication",
] as const;

const PAGE_PUBLICATION_BATCH = 100;

const PAGE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PagePublication = PagePublicationAnswer & {
  status: "loading" | "ready" | "unavailable";
};

const PAGE_PUBLICATION_STATES = [
  "editors_only",
  "public",
  "shared_by_link",
  "older_version_public",
  "older_version_shared_by_link",
  "withdrawn",
  "withdrawn_automatically",
] as const satisfies readonly PagePublicationState[];

const PAGE_VISIBILITIES = [
  "shown",
  "giving_off",
  "not_shown",
  "unchecked",
] as const satisfies readonly PageVisibility[];

const pagePublicationResponse = z.object({
  states: z.record(z.string(), z.enum(PAGE_PUBLICATION_STATES)),
  visibility: z.record(z.string(), z.enum(PAGE_VISIBILITIES)).catch({}),
});

const NOTHING_KNOWN: PagePublicationAnswer = { states: {}, visibility: {} };

export const PagePublicationContext = createContext<PagePublication | null>(
  null,
);

export function usePagePublication(
  rows: readonly { id: string; updatedAt: string | null }[],
): PagePublication {
  const {
    config: {
      routes: { api },
    },
  } = useConfig();

  const locale = useLocale()?.code || "en";

  const revisions = new Map<string, string | null>();

  for (const row of rows) {
    if (PAGE_ID.test(row.id)) {
      revisions.set(row.id.toLowerCase(), row.updatedAt);
    }
  }

  const pageIds = [...revisions.keys()].sort((first, second) =>
    first.localeCompare(second),
  );

  const query = useQuery({
    queryKey: [
      ...PAGE_PUBLICATION_QUERY_KEY,
      api,
      locale,
      pageIds,
      pageIds.map((id) => revisions.get(id)),
    ],
    enabled: pageIds.length > 0,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: true,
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
              await response.text().catch(() => undefined);
              throw new Error("The publication state request failed.");
            }

            return pagePublicationResponse.parse(await response.json());
          },
        ),
      );

      return {
        states: Object.fromEntries(
          batches.flatMap((batch) => Object.entries(batch.states)),
        ),
        visibility: Object.fromEntries(
          batches.flatMap((batch) => Object.entries(batch.visibility)),
        ),
      };
    },
  });

  if (query.isError) {
    return { status: "unavailable", ...NOTHING_KNOWN };
  }

  return query.data && !query.isFetching
    ? { status: "ready", ...query.data }
    : { status: pageIds.length > 0 ? "loading" : "ready", ...NOTHING_KNOWN };
}

export function PagePublicationProvider({
  pages,
  children,
}: PropsWithChildren<{ pages: Parameters<typeof usePagePublication>[0] }>) {
  const publication = usePagePublication(pages);

  return (
    <PagePublicationContext.Provider value={publication}>
      {children}
    </PagePublicationContext.Provider>
  );
}

export function PagePublicationBadge({ id }: { id: string }) {
  const publication = useContext(PagePublicationContext);

  if (!publication || publication.status === "loading") {
    return null;
  }

  const page = id.toLowerCase();

  return (
    <PagePublicationStateBadge
      state={publication.states[page]}
      visibility={publication.visibility[page]}
    />
  );
}
