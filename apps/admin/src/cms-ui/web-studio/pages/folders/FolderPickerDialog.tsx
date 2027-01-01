"use client";

import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@asym/ui/components/shadcn/input-group";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { cn } from "@asym/ui/lib/utils";
import { Folder, Inbox, Search } from "lucide-react";
import { useState } from "react";

import { runDetached } from "../../../../../lib/detached";
import { filterFolderNodes } from "./folder-api";
import type { FolderTreeNode } from "./folder-api";
import { FolderCommandMessages } from "./folder-dialog-parts";
import type { FolderDialogProps } from "./folder-dialog-parts";
import { UNFILED_VIEW } from "./folder-view";
import { FolderPath } from "./FolderPath";
import { useFolderCommand } from "./use-folder-command";
import type { LibraryFolders } from "./use-library-folders";

import type { ReactNode } from "react";

const placeId = (place: FolderTreeNode | null) => place?.id ?? null;

const inListOrder = (nodes: readonly FolderTreeNode[]): FolderTreeNode[] =>
  nodes.flatMap((node) => [node, ...inListOrder(node.children)]);

function PlaceRow({
  value,
  isCurrent,
  level = 1,
  icon,
  children,
}: {
  value: string;
  isCurrent: boolean;
  level?: number;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <label
      className={cn(
        "flex min-h-11 cursor-pointer items-center gap-2 rounded-md py-2 pe-3 ps-3 text-sm transition-colors hover:bg-muted has-data-checked:bg-accent has-data-checked:font-medium has-data-checked:text-accent-foreground",
        level === 2 && "ps-5 sm:ps-7",
        level === 3 && "ps-7 sm:ps-11",
        level === 4 && "ps-9 sm:ps-15",
        level >= 5 && "ps-11 sm:ps-19",
      )}
    >
      <RadioGroupItem value={value} />
      {icon}
      <span className="min-w-0 flex-1 wrap-anywhere">{children}</span>
      {isCurrent ? <Badge variant="secondary">Current</Badge> : null}
    </label>
  );
}

function usePagesNow(library: LibraryFolders, pages: readonly string[]) {
  const [atOpening] = useState(
    () => new Map(pages.map((id) => [id, library.placeOf(id)])),
  );

  const placed = library.failure
    ? []
    : pages.flatMap((pageId) => {
        const place = library.placeOf(pageId);

        return place === undefined ? [] : [{ pageId, place }];
      });

  const moved = placed.filter(({ pageId, place }) => {
    const before = atOpening.get(pageId);

    return before !== undefined && placeId(before) !== placeId(place);
  });

  const gone = library.failure ? 0 : pages.length - placed.length;
  const changes: string[] = [];

  if (gone > 0) {
    changes.push(
      pages.length === 1
        ? "This page is no longer available here."
        : `${gone} of ${pages.length} items are no longer available here and won’t be moved.`,
    );
  }

  if (pages.length === 1 && moved[0]) {
    const { place } = moved[0];

    changes.push(
      place
        ? `This page is now in “${place.name}”.`
        : "This page is now unfiled.",
    );
  } else if (moved.length > 0) {
    changes.push(
      `${moved.length} of ${pages.length} items are in another place now.`,
    );
  }

  const only = pages.length === 1 ? placed[0]?.place : undefined;

  return {
    placed,
    changes,
    count: pages.length - gone,
    current: only === undefined ? null : (only?.id ?? UNFILED_VIEW),
  };
}

type Destination =
  | { id: string; path: string | undefined }
  | { reason: string };

export function FolderPickerDialog({
  siteId,
  address,
  library,
  pages,
  returnFocus,
  onClose,
  onMoved,
}: FolderDialogProps & {
  address?: string | null;
  pages: readonly string[];
  onMoved: (result: {
    folder: FolderTreeNode | null;
    pageIds: readonly string[];
  }) => void;
}) {
  const command = useFolderCommand(library.refresh);
  const { placed, changes, count, current } = usePagesNow(library, pages);
  const [choice, setChoice] = useState<Destination | null>(null);
  const [query, setQuery] = useState("");
  const { tree } = library;
  const picked = choice && "id" in choice ? choice.id : null;
  const target = picked === null ? undefined : tree.byId.get(picked);

  if (
    choice &&
    "id" in choice &&
    choice.id !== UNFILED_VIEW &&
    (!target || target.pathLabel !== choice.path)
  ) {
    setChoice({
      reason: target
        ? "The folder you chose was renamed or moved. Choose a destination again."
        : "The folder you chose is no longer available. Choose another place.",
    });
  }

  const searching = query.trim() !== "";
  const folders = inListOrder(filterFolderNodes(tree.roots, query).nodes);

  const showUnfiled =
    !searching || UNFILED_VIEW.includes(query.trim().toLowerCase());

  const visible =
    picked === UNFILED_VIEW
      ? showUnfiled
      : folders.some((folder) => folder.id === picked);

  async function move() {
    if (!visible) {
      return;
    }

    const answer = await command.send((requestKey) => ({
      action: "moveItems",
      siteId,
      requestKey,
      expectedGeneration: library.generation,
      targetFolderId: target?.id ?? null,
      items: placed.map(({ pageId, place }) => ({
        pageId,
        expectedFolderId: placeId(place),
      })),
    }));

    if (answer.ok && answer.movedPageIds) {
      onMoved({ folder: target ?? null, pageIds: answer.movedPageIds });
      onClose();
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !command.isSending) {
          onClose();
        }
      }}
    >
      <DialogContent
        finalFocus={returnFocus}
        scrollable
        className="sm:max-w-md"
        data-folder-picker-dialog=""
      >
        <DialogHeader className="pe-6">
          <DialogTitle>
            {pages.length === 1 ? "Move to folder" : `Move ${count} items`}
          </DialogTitle>
          <DialogDescription>
            This won’t change the page address or what is published.
          </DialogDescription>
          {address ? (
            <p className="text-xs break-all text-muted-foreground">
              Web address: {address}
            </p>
          ) : null}
        </DialogHeader>
        <InputGroup>
          <InputGroupAddon>
            <Search aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search folders…"
            aria-label="Search folders"
          />
        </InputGroup>
        <FolderCommandMessages
          command={command}
          changes={
            choice && "reason" in choice ? [...changes, choice.reason] : changes
          }
        />
        <RadioGroup
          aria-label="Choose a destination folder"
          value={choice === null ? current : picked}
          disabled={command.isSending}
          onValueChange={(next: string) => {
            setChoice({ id: next, path: tree.byId.get(next)?.pathLabel });
            command.startOver();
          }}
        >
          <div className="flex min-h-28 max-h-64 flex-col gap-1 overflow-y-auto border-y py-1.5 sm:max-h-96">
            {showUnfiled ? (
              <PlaceRow
                value={UNFILED_VIEW}
                isCurrent={current === UNFILED_VIEW}
                icon={
                  <Inbox
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                }
              >
                Unfiled
              </PlaceRow>
            ) : null}
            {folders.map((folder) => (
              <PlaceRow
                key={folder.id}
                value={folder.id}
                isCurrent={current === folder.id}
                level={searching ? 1 : folder.depth}
                icon={
                  <Folder
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                }
              >
                <FolderPath
                  names={
                    searching || folder.hasDuplicateName
                      ? folder.pathSegments
                      : [folder.name]
                  }
                />
              </PlaceRow>
            ))}
            {!showUnfiled && folders.length === 0 ? (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                No matching folders.
              </p>
            ) : null}
          </div>
        </RadioGroup>
        <DialogFooter className="flex-row justify-end">
          <Button
            type="button"
            variant="outline"
            disabled={command.isSending}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            focusableWhenDisabled
            disabled={
              command.isSending ||
              command.isRefreshing ||
              !visible ||
              picked === current ||
              placed.length === 0 ||
              command.failure?.permissionLost === true
            }
            onClick={() => runDetached(move())}
          >
            {command.isSending ? "Moving…" : "Move"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
