"use client";

import { useConfig, useLocale } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import { formatAdminURL } from "payload/shared";
import { createContext, useContext, useState } from "react";
import { z } from "zod";

import { PagePublicationStateBadge } from "../page-publication-badge";

import type { PagePublicationAnswer } from "../../../../../cms/page-publication";
import type {
  PagePublicationState,
  PageVisibility,
} from "@asym/api/cms/publish/page-publication";
import type { UseQueryResult } from "@tanstack/react-query";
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

type CheckedPagePublication = PagePublication & Pick<UseQueryResult, "refetch">;

type KnownPublicationEntry = {
  revision: string | null;
  state: PagePublicationState;
  visibility?: PageVisibility;
  path?: string;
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
  paths: z.record(z.string(), z.string()).catch({}),
});

const NOTHING_KNOWN: Omit<PagePublication, "status"> = {
  states: {},
  visibility: {},
  paths: {},
};

export const PagePublicationContext = createContext<PagePublication | null>(
  null,
);

function knownEntryKey(api: string, locale: string, id: string): string {
  return `${api}|${locale}|${id}`;
}

function mergeKnownPublication(
  previous: ReadonlyMap<string, KnownPublicationEntry>,
  api: string,
  locale: string,
  pageIds: readonly string[],
  pageRevisions: readonly (string | null)[],
  result: Omit<PagePublication, "status">,
): ReadonlyMap<string, KnownPublicationEntry> {
  let changed = false;
  const next = new Map(previous);

  for (const [index, id] of pageIds.entries()) {
    const revision = pageRevisions[index] ?? null;
    const key = knownEntryKey(api, locale, id);
    const state = result.states[id];

    if (!state) {
      if (next.delete(key)) {
        changed = true;
      }

      continue;
    }

    const visibility = result.visibility[id];
    const path = result.paths?.[id];
    const existing = next.get(key);

    if (
      existing?.revision !== revision ||
      existing.state !== state ||
      existing.visibility !== visibility ||
      existing.path !== path
    ) {
      next.set(key, { revision, state, visibility, path });
      changed = true;
    }
  }

  return changed ? next : previous;
}

export function usePagePublication(
  rows: readonly { id: string; updatedAt: string | null }[],
): CheckedPagePublication {
  const {
    config: {
      routes: { api },
    },
  } = useConfig();

  const locale = useLocale()?.code || "en";

  const [known, setKnown] = useState<
    ReadonlyMap<string, KnownPublicationEntry>
  >(() => new Map());

  const revisions = new Map<string, string | null>();

  for (const row of rows) {
    if (PAGE_ID.test(row.id)) {
      revisions.set(row.id.toLowerCase(), row.updatedAt);
    }
  }

  const pageIds = [...revisions.keys()].sort((first, second) =>
    first.localeCompare(second),
  );

  const pageRevisions = pageIds.map((id) => revisions.get(id) ?? null);

  const query = useQuery({
    queryKey: [
      ...PAGE_PUBLICATION_QUERY_KEY,
      api,
      locale,
      pageIds,
      pageRevisions,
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

      const result = {
        states: Object.fromEntries(
          batches.flatMap((batch) => Object.entries(batch.states)),
        ),
        visibility: Object.fromEntries(
          batches.flatMap((batch) => Object.entries(batch.visibility)),
        ),
        paths: Object.fromEntries(
          batches.flatMap((batch) => Object.entries(batch.paths)),
        ),
      };

      if (!signal.aborted) {
        setKnown((previous) =>
          mergeKnownPublication(
            previous,
            api,
            locale,
            pageIds,
            pageRevisions,
            result,
          ),
        );
      }

      return result;
    },
  });

  const { refetch } = query;

  if (query.isError) {
    return { status: "unavailable", ...NOTHING_KNOWN, refetch };
  }

  if (query.data && !query.isFetching) {
    return { status: "ready", ...query.data, refetch };
  }

  if (pageIds.length === 0) {
    return { status: "ready", ...NOTHING_KNOWN, refetch };
  }

  const states: Record<string, PagePublicationState> = {};
  const visibility: Record<string, PageVisibility> = {};
  const paths: Record<string, string> = {};

  for (const id of pageIds) {
    const entry = known.get(knownEntryKey(api, locale, id));

    if (entry && entry.revision === (revisions.get(id) ?? null)) {
      states[id] = entry.state;

      if (entry.visibility) {
        visibility[id] = entry.visibility;
      }

      if (entry.path) {
        paths[id] = entry.path;
      }
    }
  }

  return { status: "loading", states, visibility, paths, refetch };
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

  if (!publication) {
    return null;
  }

  const page = id.toLowerCase();
  const state = publication.states[page];

  if (publication.status === "loading" && state === undefined) {
    return null;
  }

  return (
    <PagePublicationStateBadge
      state={state}
      visibility={publication.visibility[page]}
    />
  );
}
