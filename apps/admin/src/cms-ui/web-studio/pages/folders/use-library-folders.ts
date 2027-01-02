"use client";

import { useConfig } from "@payloadcms/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import { isString } from "../../../../../lib/value-guards";
import { buildFolderTree, fetchFoldersState } from "./folder-api";
import type {
  FolderCommandFailure,
  FolderTree,
  FolderTreeNode,
  FoldersStateResponse,
} from "./folder-api";

const LIST_FOLDERS = ["web-studio", "folders-workspace"];
const PAGE_FOLDER = ["web-studio", "page-folder"];

export type PagePlace = FolderTreeNode | null | undefined;

export type LibraryFolders = {
  generation: string | null;
  siteId: string | null;
  tree: FolderTree;
  placeOf: (pageId: string) => PagePlace;
  failure: FolderCommandFailure | null;
  isLoading: boolean;
  isFresh: boolean;
  siteIsGone: boolean;
  refresh: () => Promise<FolderCommandFailure | null>;
};

type KnownAnswer = { answer: FoldersStateResponse; homeId: string | null };

export function useMarkFoldersOld() {
  const client = useQueryClient();

  return useCallback(async () => {
    await Promise.all(
      [LIST_FOLDERS, PAGE_FOLDER].map((queryKey) =>
        client.invalidateQueries({ queryKey }),
      ),
    );
  }, [client]);
}

export function useLibraryFolders({
  requestedSiteId,
  view,
  pageIds,
  enabled,
}: {
  requestedSiteId: string | null;
  view: string | null;
  pageIds: readonly string[];
  enabled: boolean;
}): LibraryFolders {
  const {
    config: { routes },
  } = useConfig();

  const askedFor = [...new Set(pageIds)].sort();
  const scope = view === null ? PAGE_FOLDER : [...LIST_FOLDERS, view];

  const {
    data: latest,
    fetchStatus,
    refetch,
  } = useQuery({
    queryKey: [...scope, routes.api, requestedSiteId, askedFor.join(",")],
    enabled,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }) =>
      await fetchFoldersState({
        apiRoute: routes.api,
        siteId: requestedSiteId,
        pageIds: askedFor,
        signal,
      }),
  });

  const [known, setKnown] = useState<KnownAnswer | null>(null);
  const answer = latest?.ok === true ? latest.data : null;
  const failure = latest?.ok === false ? latest : null;

  if (answer !== null && answer !== known?.answer) {
    setKnown({
      answer,
      homeId:
        requestedSiteId === null ? answer.siteId : (known?.homeId ?? null),
    });
  }

  const siteId = requestedSiteId ?? known?.homeId ?? null;
  const shown = known?.answer.siteId === siteId ? known.answer : null;
  const tree = useMemo(() => buildFolderTree(shown?.folders ?? []), [shown]);
  const placements = failure ? undefined : shown?.placements;

  const placeOf = useCallback(
    (pageId: string) => {
      const folderId = placements?.[pageId];

      return isString(folderId) ? tree.byId.get(folderId) : folderId;
    },
    [placements, tree],
  );

  const refresh = useCallback(async () => {
    const { data } = await refetch();

    return data?.ok === false ? data : null;
  }, [refetch]);

  const isSettled = fetchStatus === "idle";

  return {
    siteId,
    generation: shown?.generation ?? null,
    tree,
    placeOf,
    failure,
    isLoading: enabled && shown === null && failure === null,
    isFresh: isSettled && answer !== null,
    siteIsGone:
      isSettled && requestedSiteId !== null && failure?.status === 404,
    refresh,
  };
}
