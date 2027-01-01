"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { focusOn, pageHeading, useFocusHandoff } from "@asym/ui/hooks";
import { useConfig } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { RefObject } from "react";

import { runDetached } from "../../../../lib/detached";
import {
  buildFolderTree,
  fetchFoldersState,
} from "../pages/folders/folder-api";
import type { FoldersStateResponse } from "../pages/folders/folder-api";

export const FOLDER_RETRY_ID = "page-folder-retry";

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
    : `Couldn’t check the folder. Try again or create this ${noun} without it.`;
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
    dataUpdatedAt,
    isPending,
    isFetching,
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

  const readDestination = (data: FoldersStateResponse) => {
    if (data.siteId !== folderSiteId || !data.generation) {
      return null;
    }

    const folder = buildFolderTree(data.folders).byId.get(folderId);

    return folder
      ? {
          folderId,
          path: folder.pathLabel,
          expectedGeneration: data.generation,
        }
      : null;
  };

  const destination = answer?.ok ? readDestination(answer.data) : null;

  const isGone = answer?.ok
    ? answer.data.siteId === folderSiteId &&
      answer.data.generation !== null &&
      !destination
    : answer?.status === 404;

  const isElsewhere = chosenSiteId !== "" && chosenSiteId !== folderSiteId;
  const canBeUsed = !isGone && !isElsewhere;

  return {
    destination: canBeUsed && !isDeclined ? destination : null,
    blocked: canBeUsed && !isDeclined && !destination,
    answered: !isPending,
    dataUpdatedAt,
    isChecking: isPending || isFetching,
    canBeUsed,
    isDeclined,
    sentence: folderSentence({
      noun,
      name: destination?.path,
      isGone,
      isElsewhere,
      isDeclined,
      isChecking: isPending || isFetching,
    }),
    toggle: () => setIsDeclined(!isDeclined),
    checkAgain: async () => {
      const { data } = await refetch();

      return data?.ok ? readDestination(data.data) : null;
    },
  };
}

export function NewPageFolderLine({
  folder,
  disabled,
  submitRef,
}: {
  folder: NonNullable<ReturnType<typeof useNewPageFolder>>;
  disabled: boolean;
  submitRef: RefObject<HTMLButtonElement | null>;
}) {
  const toggle = useRef<HTMLButtonElement>(null);

  const handoff = useFocusHandoff(
    (from) =>
      focusOn(toggle.current) ||
      focusOn(submitRef.current) ||
      focusOn(pageHeading(from)),
  );

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
      <p role="status" className="min-w-0 wrap-anywhere">
        <span key={folder.blocked ? folder.dataUpdatedAt : undefined}>
          {folder.sentence}
        </span>
      </p>
      {folder.blocked && folder.answered ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          id={FOLDER_RETRY_ID}
          ref={handoff}
          disabled={disabled || folder.isChecking}
          focusableWhenDisabled
          onClick={() => runDetached(folder.checkAgain())}
        >
          Try again
        </Button>
      ) : null}
      {folder.canBeUsed ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          ref={toggle}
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
