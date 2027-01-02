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
  FOLDERS_CHANGED,
  formatRemovalCollision,
  formatRemovalSummary,
} from "../../../../cms/folders/copy";
import { fetchRemovalPreview } from "./folder-api";
import type { RemovePreviewResponse } from "./folder-api";
import { FolderCommandMessages } from "./folder-dialog-parts";
import type { FolderDialogProps } from "./folder-dialog-parts";
import { useFolderCommand } from "./use-folder-command";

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

function RemovalAnnouncement({ message }: { message: string }) {
  const [spoken, setSpoken] = useState({ last: message, text: "" });

  if (message && message !== spoken.last) {
    setSpoken({ last: message, text: message });
  } else if (!message && spoken.text) {
    setSpoken({ last: spoken.last, text: "" });
  }

  return (
    <p aria-live="polite" aria-atomic="true" className="sr-only">
      {spoken.text}
    </p>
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
  const [opened] = useState(() => library.tree.byId.get(folderId));
  const { plan, ...preview } = useRemovalPreview(siteId, folderId);
  const [hasChanged, setHasChanged] = useState(false);

  const isGone =
    preview.failure?.status === 404 ||
    (!library.tree.byId.has(folderId) && !command.failure?.retryable);

  const isBlocked = isGone || plan?.canRemove === false;
  const changes: string[] = [];
  const shown = isGone ? null : plan;
  const question = shown ? `Remove “${shown.folder.name}”?` : "Remove folder?";

  const summary = shown
    ? formatRemovalSummary({
        itemCount: shown.itemCount,
        childFolderCount: shown.childFolderCount,
        destinationName: shown.destination.name,
      })
    : "";

  if (isGone) {
    changes.push("This folder is no longer there.");
  } else {
    if (hasChanged) {
      changes.push(FOLDERS_CHANGED);
    }

    if (plan && opened && plan.folder.name !== opened.name) {
      changes.push(`“${opened.name}” is now called “${plan.folder.name}”.`);
    }

    if (plan && opened && plan.folder.parentId !== opened.parentId) {
      changes.push(
        plan.destination.name
          ? `This folder is now inside “${plan.destination.name}”.`
          : "This folder is now at the top level.",
      );
    }
  }

  async function remove() {
    if (!plan || isBlocked || command.isSending) {
      return;
    }

    setHasChanged(false);

    const answer = await command.send((requestKey) => ({
      action: "remove",
      siteId,
      requestKey,
      expectedGeneration: plan.generation,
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
            <span className="wrap-anywhere">{question}</span>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {preview.isLoading ? "Checking what is inside this folder…" : null}
            {summary}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <RemovalAnnouncement
          message={summary ? `${question} ${summary}` : ""}
        />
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
