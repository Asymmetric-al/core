"use client";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { useConfig } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import { formatAdminURL } from "payload/shared";
import { z } from "zod";

import { buildPageAddressMap } from "../../../../cms/page-address";
import { documentReferenceId } from "../../collections/shared/document-workspace/use-document-release-head";

import type { usePagePublication } from "../../collections/shared/list-workspace/page-publication";
import type { SitePageSummary } from "./page-tree-model";

export const SITE_PAGES_QUERY_KEY = ["web-studio", "site-pages"] as const;

export const SITE_PAGE_ORDERS_QUERY_KEY = [
  "web-studio",
  "site-page-orders",
] as const;

const PAGE_BATCH_LIMIT = budgetLimit("studio.listRows");
const MAX_SITE_PAGES = budgetLimit("studio.sitePages");

const MAX_BATCHES =
  PAGE_BATCH_LIMIT > 0 ? Math.ceil(MAX_SITE_PAGES / PAGE_BATCH_LIMIT) : 0;

const rawPageSchema = z.object({
  id: z.union([z.string(), z.number().transform(String)]).nullable(),
  site: documentReferenceId.optional().catch(null),
  title: z.string().nullish().catch(null),
  slug: z.string().nullish().catch(null),
  family: z.string().nullish().catch(null),
  parentPage: documentReferenceId.optional().catch(null),
  updatedAt: z.string().nullish().catch(null),
});

const pagesResponseSchema = z.object({
  docs: z.array(rawPageSchema),
  hasNextPage: z.boolean().optional().catch(false),
  nextPage: z.number().nullable().optional().catch(null),
});

const rawPageOrderSchema = z.object({
  id: z.union([z.string(), z.number().transform(String)]),
  page: documentReferenceId.unwrap().unwrap(),
  position: z.number().nonnegative(),
});

const pageOrdersResponseSchema = z.object({
  docs: z.array(rawPageOrderSchema),
  hasNextPage: z.boolean(),
  nextPage: z.number().int().positive().nullish(),
});

export async function fetchSitePages({
  apiRoute,
  siteId,
  signal,
}: {
  apiRoute: string;
  siteId: string;
  signal?: AbortSignal;
}): Promise<SitePageSummary[]> {
  if (MAX_BATCHES === 0) {
    throw new Error("Couldn’t load the website’s pages.");
  }

  const collected: SitePageSummary[] = [];
  let page = 1;

  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    const params = new URLSearchParams({
      draft: "true",
      depth: "0",
      limit: String(PAGE_BATCH_LIMIT),
      page: String(page),
      sort: "-createdAt,id",
      "where[site][equals]": siteId,
      "select[site]": "true",
      "select[title]": "true",
      "select[slug]": "true",
      "select[family]": "true",
      "select[parentPage]": "true",
      "select[updatedAt]": "true",
    });

    const response = await fetch(
      formatAdminURL({ apiRoute, path: `/pages?${params}` }),
      { cache: "no-store", credentials: "include", signal },
    );

    if (!response.ok) {
      await response.text().catch(() => undefined);
      throw new Error("Couldn’t load the website’s pages.");
    }

    const parsed = pagesResponseSchema.safeParse(await response.json()).data;

    if (!parsed) {
      throw new Error("Couldn’t load the website’s pages.");
    }

    for (const doc of parsed.docs) {
      if (doc.id === null || (doc.site && doc.site !== siteId)) {
        continue;
      }

      const title = doc.title?.trim();

      const summary: SitePageSummary = {
        id: doc.id,
        title: title || doc.slug?.trim() || doc.id,
        slug: doc.slug?.trim() || "",
        family: doc.family?.trim() || "standard",
        parentPage: doc.parentPage ?? null,
        updatedAt: doc.updatedAt ?? "",
      };

      if (!title) {
        summary.untitled = true;
      }

      collected.push(summary);

      if (collected.length >= MAX_SITE_PAGES) {
        return collected;
      }
    }

    if (
      !parsed.hasNextPage ||
      parsed.nextPage === null ||
      parsed.nextPage === undefined ||
      parsed.nextPage <= page
    ) {
      break;
    }

    page = parsed.nextPage;
  }

  return collected;
}

export async function fetchSitePageOrders({
  apiRoute,
  siteId,
  signal,
}: {
  apiRoute: string;
  siteId: string;
  signal?: AbortSignal;
}): Promise<Map<string, number>> {
  const positions = new Map<string, number>();
  let page = 1;

  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    const params = new URLSearchParams({
      depth: "0",
      limit: String(PAGE_BATCH_LIMIT),
      page: String(page),
      sort: "id",
      "where[site][equals]": siteId,
      "select[page]": "true",
      "select[position]": "true",
    });

    const response = await fetch(
      formatAdminURL({ apiRoute, path: `/page-orders?${params}` }),
      { cache: "no-store", credentials: "include", signal },
    );

    if (!response.ok) {
      await response.text().catch(() => undefined);
      throw new Error("Couldn’t load the page order.");
    }

    const parsed = pageOrdersResponseSchema.safeParse(
      await response.json(),
    ).data;

    if (!parsed || positions.size + parsed.docs.length > MAX_SITE_PAGES) {
      throw new Error("Couldn’t load the page order.");
    }

    for (const doc of parsed.docs) {
      positions.set(doc.page.toLowerCase(), doc.position);
    }

    if (!parsed.hasNextPage) {
      return positions;
    }

    if (parsed.nextPage !== page + 1) {
      throw new Error("Couldn’t load the page order.");
    }

    page = parsed.nextPage;
  }

  throw new Error("Couldn’t load the page order.");
}

export function useSitePages(siteId: string | null) {
  const {
    config: {
      routes: { api },
    },
  } = useConfig();

  return useQuery<SitePageSummary[]>({
    queryKey: [...SITE_PAGES_QUERY_KEY, api, siteId],
    enabled: Boolean(siteId),
    gcTime: 0,
    staleTime: 0,
    networkMode: "always",
    refetchOnReconnect: true,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: ({ signal }) => {
      if (!siteId) {
        return Promise.resolve([]);
      }

      return fetchSitePages({ apiRoute: api, siteId, signal });
    },
  });
}

export function recheckParentAddress(
  sitePages: Pick<ReturnType<typeof useSitePages>, "isError" | "refetch">,
  parentPublication: Pick<
    ReturnType<typeof usePagePublication>,
    "refetch" | "status"
  >,
) {
  return Promise.all([
    ...(sitePages.isError ? [sitePages.refetch()] : []),
    ...(parentPublication.status === "unavailable"
      ? [parentPublication.refetch()]
      : []),
  ]);
}

export function useSitePageOrders(siteId: string | null) {
  const {
    config: {
      routes: { api },
    },
  } = useConfig();

  return useQuery<Map<string, number>>({
    queryKey: [...SITE_PAGE_ORDERS_QUERY_KEY, api, siteId],
    enabled: Boolean(siteId),
    gcTime: 0,
    staleTime: 0,
    networkMode: "always",
    refetchOnReconnect: true,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: ({ signal }) => {
      if (!siteId) {
        return Promise.resolve(new Map<string, number>());
      }

      return fetchSitePageOrders({ apiRoute: api, siteId, signal });
    },
  });
}

export function useSitePageDirectory(siteIds: readonly string[]) {
  const {
    config: {
      routes: { api },
    },
  } = useConfig();

  const sortedIds = [...new Set(siteIds.map((id) => id.toLowerCase()))].sort(
    (left, right) => left.localeCompare(right),
  );

  return useQuery<{
    addresses: Map<string, string>;
    titles: Map<string, string>;
  }>({
    queryKey: [...SITE_PAGES_QUERY_KEY, "addresses", api, sortedIds],
    enabled: sortedIds.length > 0,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async ({ signal }) => {
      const lists = await Promise.all(
        sortedIds.map((siteId) =>
          fetchSitePages({ apiRoute: api, siteId, signal }),
        ),
      );

      const addresses = new Map<string, string>();
      const titles = new Map<string, string>();

      for (const pages of lists) {
        for (const page of pages) {
          titles.set(page.id.toLowerCase(), page.title);
        }

        for (const [id, address] of buildPageAddressMap(pages).entries()) {
          addresses.set(id, address);
        }
      }

      return { addresses, titles };
    },
  });
}
