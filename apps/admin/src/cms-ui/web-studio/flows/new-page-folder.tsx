"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { useConfig } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { fetchFoldersState } from "../pages/folders/folder-api";

type FolderFacts = {
  noun: string;
  name: string | undefined;
  isGone: boolean;
  isElsewhere: boolean;
  isDeclined: boolean;
  isChecking: boolean;
};

function folderSentence(facts: FolderFacts) {
  const { noun, name } = facts;

  if (facts.isElsewhere) {
    return `${name ? `“${name}”` : "The folder"} belongs to another website, so this ${noun} won’t be in a folder.`;
  }

  if (facts.isGone) {
    return `The folder is no longer there, so this ${noun} won’t be in a folder.`;
  }

  if (facts.isDeclined) {
    return `This ${noun} won’t be in a folder.`;
  }

  if (name) {
    return `This ${noun} will be in “${name}”.`;
  }

  return facts.isChecking
    ? "Checking the folder…"
    : `This ${noun} will be in the folder you came from.`;
}

export function useNewPageFolder({
  noun,
  folderId,
  folderSiteId,
  chosenSiteId,
}: {
  noun: string;
  folderId: string | null;
  folderSiteId: string;
  chosenSiteId: string;
}) {
  const {
    config: { routes },
  } = useConfig();

  const [isDeclined, setIsDeclined] = useState(false);
  const isKnown = folderId !== null && folderSiteId !== "";

  const {
    data: answer,
    isPending,
    refetch,
  } = useQuery({
    queryKey: ["web-studio", "new-page-folder", routes.api, folderSiteId],
    enabled: isKnown,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }) =>
      await fetchFoldersState({
        apiRoute: routes.api,
        siteId: folderSiteId,
        signal,
      }),
  });

  if (!isKnown) {
    return null;
  }

  const folder = answer?.ok
    ? answer.data.folders.find(({ id }) => id === folderId)
    : undefined;

  const isGone = answer?.ok ? !folder : answer?.status === 404;
  const isElsewhere = chosenSiteId !== "" && chosenSiteId !== folderSiteId;
  const canBeUsed = !isGone && !isElsewhere;

  return {
    idToSend: canBeUsed && !isDeclined ? folderId : null,
    canBeUsed,
    isDeclined,
    sentence: folderSentence({
      noun,
      name: folder?.name,
      isGone,
      isElsewhere,
      isDeclined,
      isChecking: isPending,
    }),
    toggle: () => setIsDeclined(!isDeclined),
    checkAgain: async () => {
      await refetch();
    },
  };
}

export function NewPageFolderLine({
  folder,
  disabled,
}: {
  folder: NonNullable<ReturnType<typeof useNewPageFolder>>;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
      <p role="status" className="min-w-0 wrap-anywhere">
        {folder.sentence}
      </p>
      {folder.canBeUsed ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          focusableWhenDisabled
          onClick={folder.toggle}
        >
          {folder.isDeclined ? "Use the folder" : "Don’t use the folder"}
        </Button>
      ) : null}
    </div>
  );
}
