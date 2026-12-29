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
import { Input } from "@asym/ui/components/shadcn/input";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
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

export type PickerPage = { id: string; slug: string | null };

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
      style={{ paddingInlineStart: `${12 + Math.min(level - 1, 4) * 16}px` }}
      className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md py-2 pe-3 text-sm transition-colors hover:bg-muted has-data-checked:bg-accent has-data-checked:font-medium has-data-checked:text-accent-foreground"
    >
      <RadioGroupItem value={value} />
      {icon}
      <span className="min-w-0 flex-1 wrap-anywhere">{children}</span>
      {isCurrent ? <Badge variant="secondary">Current</Badge> : null}
    </label>
  );
}

function usePagesNow(library: LibraryFolders, pages: readonly PickerPage[]) {
  const [atOpening] = useState(
    () => new Map(pages.map(({ id }) => [id, library.placeOf(id)])),
  );

  const placed = library.failure
    ? []
    : pages.flatMap((page) => {
        const place = library.placeOf(page.id);

        return place === undefined ? [] : [{ page, place }];
      });

  const moved = placed.filter(({ page, place }) => {
    const before = atOpening.get(page.id);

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

export function FolderPickerDialog({
  siteId,
  library,
  pages,
  returnFocus,
  onClose,
  onMoved,
}: FolderDialogProps & {
  pages: readonly PickerPage[];
  onMoved: (result: { folder: FolderTreeNode | null; count: number }) => void;
}) {
  const command = useFolderCommand(library.refresh);
  const { placed, changes, count, current } = usePagesNow(library, pages);
  const [picked, setPicked] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const { tree } = library;
  const target = picked === null ? undefined : tree.byId.get(picked);
  const isTargetGone = picked !== null && picked !== UNFILED_VIEW && !target;
  const searching = query.trim() !== "";
  const folders = inListOrder(filterFolderNodes(tree.roots, query).nodes);

  const showUnfiled =
    !searching || UNFILED_VIEW.includes(query.trim().toLowerCase());

  const slug = pages.length === 1 ? pages[0]?.slug : null;

  async function move() {
    const answer = await command.send((requestKey) => ({
      action: "moveItems",
      siteId,
      requestKey,
      targetFolderId: target?.id ?? null,
      items: placed.map(({ page, place }) => ({
        pageId: page.id,
        expectedFolderId: placeId(place),
      })),
    }));

    if (answer.ok) {
      onMoved({ folder: target ?? null, count: placed.length });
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
        className="flex max-h-[85dvh] flex-col overflow-y-auto max-sm:top-0 max-sm:left-0 max-sm:h-[100dvh] max-sm:max-h-[100dvh] max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none sm:max-w-md [@media(max-height:32rem)]:max-h-[100dvh] [@media(max-height:32rem)]:gap-2 [@media(max-height:32rem)]:p-4"
        data-folder-picker-dialog=""
      >
        <DialogHeader className="pe-6">
          <DialogTitle>
            {pages.length === 1 ? "Move to folder" : `Move ${count} items`}
          </DialogTitle>
          <DialogDescription>
            This won’t change the page address or what is published.
          </DialogDescription>
          {slug ? (
            <p className="text-xs break-all text-muted-foreground">
              Web address: /{slug.replace(/^\/+/, "")}
            </p>
          ) : null}
        </DialogHeader>
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search folders…"
            aria-label="Search folders"
            className="ps-9"
          />
        </div>
        <FolderCommandMessages
          command={command}
          changes={
            isTargetGone
              ? [
                  ...changes,
                  "The folder you chose is no longer available. Choose another place.",
                ]
              : changes
          }
        />
        <RadioGroup
          aria-label="Choose a destination folder"
          value={isTargetGone ? null : (picked ?? current)}
          disabled={command.isSending}
          onValueChange={(next: string) => {
            setPicked(next);
            command.startOver();
          }}
          className="flex min-h-28 flex-1 flex-col gap-1 overflow-y-auto rounded-md border p-1.5"
        >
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
              picked === null ||
              picked === current ||
              isTargetGone ||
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
