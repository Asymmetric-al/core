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

type SaveAnswers = { savedAt: string | null; refusals: number };

export function useMenuPages(
  site: string | null,
  linkedPages: readonly string[],
  {
    savedAt,
    refusedPage,
  }: { savedAt: string | null; refusedPage: FormField | undefined },
) {
  const {
    config: {
      routes: { api },
    },
  } = useConfig();

  const editor = useId();
  const [refusal, setRefusal] = useState({ refusedPage, savedAt, refusals: 0 });
  const { refusals } = refusal;

  if (refusedPage && refusedPage !== refusal.refusedPage) {
    setRefusal({ refusedPage, savedAt, refusals: refusals + 1 });
  }

  const answers = useRef<SaveAnswers>({ savedAt, refusals });
  const answersBeforeRead = useRef<SaveAnswers | null>(null);

  useLayoutEffect(() => {
    answers.current = { savedAt, refusals };
  }, [refusals, savedAt]);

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

      return { pages, ...before };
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
      (before.refusals !== refusals ||
        (isLacking && before.savedAt !== savedAt))
    ) {
      runDetached(refetch());
    }
  }, [isFetching, isLacking, refetch, refusals, savedAt]);

  return {
    choices,
    isError,
    isFetching,
    isPending,
    isReadAfterSave: data?.savedAt === savedAt,
    hasFailedAfterRefusal:
      isError &&
      !isFetching &&
      refusal.savedAt === savedAt &&
      data?.refusals !== refusals,
    refetch,
  };
}

export type MenuPages = ReturnType<typeof useMenuPages>;
