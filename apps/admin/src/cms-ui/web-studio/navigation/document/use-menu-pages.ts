"use client";

import { useConfig } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { runDetached } from "../../../../../lib/detached";
import { buildPageAddressMap } from "../../../../cms/page-address";
import {
  fetchSitePages,
  SITE_PAGES_QUERY_KEY,
} from "../../pages/shared/use-site-pages";

import type { MenuPage } from "./menu-editor";
import type { FormField } from "payload";

export type PageChoice = MenuPage & { name: string; address: string | null };

type SaveAnswers = {
  savedAt: string | null;
  refusedPage: FormField | undefined;
};

export function useMenuPages(
  site: string | null,
  linkedPages: readonly string[],
  { savedAt, refusedPage }: SaveAnswers,
) {
  const {
    config: {
      routes: { api },
    },
  } = useConfig();

  const editor = useId();
  const [lastRefused, setLastRefused] = useState(refusedPage);

  if (refusedPage && refusedPage !== lastRefused) {
    setLastRefused(refusedPage);
  }

  const answers = useRef<SaveAnswers>({ savedAt, refusedPage: lastRefused });
  const answersBeforeRead = useRef<SaveAnswers | null>(null);

  useLayoutEffect(() => {
    answers.current = { savedAt, refusedPage: lastRefused };
  }, [lastRefused, savedAt]);

  function beginRead() {
    answersBeforeRead.current = answers.current;

    return answers.current;
  }

  const { data, isError, isFetching, isPending, refetch } = useQuery({
    queryKey: [...SITE_PAGES_QUERY_KEY, "menu", api, site, editor],
    enabled: Boolean(site),
    gcTime: 0,
    staleTime: 0,
    networkMode: "always",
    refetchOnReconnect: true,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async ({ signal }) => {
      const before = beginRead();

      const pages = site
        ? await fetchSitePages({ apiRoute: api, siteId: site, signal })
        : [];

      return { pages, savedAt: before.savedAt };
    },
  });

  const pages = data?.pages;

  const choices = useMemo<PageChoice[] | null>(() => {
    if (!pages) {
      return null;
    }

    const addresses = buildPageAddressMap(pages);

    return pages
      .map(({ id, title, untitled }) => ({
        id,
        title: untitled ? "" : title,
        name: untitled ? "Untitled page" : title,
        address: addresses.get(id.toLowerCase()) ?? null,
      }))
      .sort(
        (first, second) =>
          first.name.localeCompare(second.name) ||
          (first.address ?? "").localeCompare(second.address ?? ""),
      );
  }, [pages]);

  const isLacking = linkedPages.some((id) =>
    Boolean(choices?.every((page) => page.id !== id)),
  );

  useEffect(() => {
    const before = answersBeforeRead.current;

    if (
      before &&
      !isFetching &&
      (before.refusedPage !== lastRefused ||
        (isLacking && before.savedAt !== savedAt))
    ) {
      runDetached(refetch());
    }
  }, [isFetching, isLacking, lastRefused, refetch, savedAt]);

  return {
    choices,
    isError,
    isFetching,
    isPending,
    isReadAfterSave: data?.savedAt === savedAt,
    refetch,
  };
}

export type MenuPages = ReturnType<typeof useMenuPages>;
