"use client";

import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useConfig } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { runDetached } from "../../../../../lib/detached";
import {
  formatRemovalCollision,
  formatRemovalSummary,
} from "../../../../cms/folders/copy";
import { fetchRemovalPreview } from "./folder-api";
import type { RemovePreviewResponse } from "./folder-api";
import { FolderCommandMessages } from "./folder-dialog-parts";
import type { FolderDialogProps } from "./folder-dialog-parts";
import { useFolderCommand } from "./use-folder-command";
import { useFolderNow } from "./use-folder-now";

const CHANGED =
  "This folder changed while the dialog was open. Review the updated summary before removing.";

function useRemovalPreview(siteId: string, folderId: string) {
  const {
    config: { routes },
  } = useConfig();

  const { data, isFetching, refetch } = useQuery({
    queryKey: [
      "web-studio",
      "folder-remove-preview",
      routes.api,
      siteId,
      folderId,
    ],
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }) =>
      await fetchRemovalPreview({
        apiRoute: routes.api,
        siteId,
        folderId,
        signal,
      }),
  });

  return {
    plan: data?.ok === true && !isFetching ? data.preview : null,
    failure: data?.ok === false && !isFetching ? data : null,
    isLoading: isFetching,
    reload: refetch,
  };
}

function Collisions({ plan }: { plan: RemovePreviewResponse }) {
  return (
    <Alert variant="destructive">
      <AlertDescription>
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {plan.collisions.map((collision) => (
            <li key={collision.childFolderId}>
              {formatRemovalCollision({
                childName: collision.childName,
                existingName: collision.existingName,
                destinationName: plan.destination.name,
              })}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

export function RemoveFolderDialog({
  siteId,
  library,
  folderId,
  returnFocus,
  onClose,
  onRemoved,
}: FolderDialogProps & {
  folderId: string;
  onRemoved: (folder: { name: string; aboveId: string | null }) => void;
}) {
  const command = useFolderCommand(library.refresh);
  const folder = useFolderNow(library, folderId);
  const { plan, ...preview } = useRemovalPreview(siteId, folderId);
  const [hasChanged, setHasChanged] = useState(false);
  const isGone = folder.now === undefined && !command.failure?.retryable;
  const isBlocked = isGone || plan?.canRemove === false;

  const changes =
    hasChanged && !isGone ? [CHANGED, ...folder.changes] : folder.changes;

  async function remove() {
    if (!plan) {
      return;
    }

    setHasChanged(false);

    const answer = await command.send((requestKey) => ({
      action: "remove",
      siteId,
      requestKey,
      folderId,
      expectedRevision: plan.folder.revision,
      expectedConsequenceDigest: plan.consequenceDigest,
    }));

    if (answer.ok) {
      onRemoved({ name: plan.folder.name, aboveId: plan.destination.id });
      onClose();
    } else if (answer.stale && answer.status === 409) {
      command.startOver();
      setHasChanged(true);
      await Promise.all([library.refresh(), preview.reload()]);
    }
  }

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !command.isSending) {
          onClose();
        }
      }}
    >
      <AlertDialogContent scrollable finalFocus={returnFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <span className="wrap-anywhere">Remove “{folder.name}”?</span>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {preview.isLoading ? "Checking what is inside this folder…" : null}
            {plan && !isGone
              ? formatRemovalSummary({
                  itemCount: plan.itemCount,
                  childFolderCount: plan.childFolderCount,
                  destinationName: plan.destination.name,
                })
              : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {preview.isLoading ? (
          <div aria-busy="true" className="flex flex-col gap-2 py-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        ) : null}
        {plan && plan.collisions.length > 0 ? <Collisions plan={plan} /> : null}
        <FolderCommandMessages
          command={command}
          failure={isGone ? null : (command.failure ?? preview.failure)}
          changes={changes}
          onTryAgain={() =>
            runDetached(command.failure ? remove() : preview.reload())
          }
        />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={command.isSending}>
            {isBlocked ? "Close" : "Cancel"}
          </AlertDialogCancel>
          {isBlocked ? null : (
            <Button
              type="button"
              variant="destructive"
              focusableWhenDisabled
              disabled={
                !plan ||
                command.isSending ||
                command.failure?.permissionLost === true
              }
              onClick={() => runDetached(remove())}
            >
              {command.isSending ? "Removing…" : "Remove folder"}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
