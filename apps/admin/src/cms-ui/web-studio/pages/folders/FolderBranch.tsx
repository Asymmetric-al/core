"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { cn } from "@asym/ui/lib/utils";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  MoreHorizontal,
} from "lucide-react";
import { useRef } from "react";

import { MAX_FOLDER_DEPTH } from "../../../../cms/folders/name-rules";
import type { FolderTreeNode } from "./folder-api";
import { usePagesFolders } from "./pages-folder-context";
import type { FolderTask } from "./pages-folder-context";

const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

function FolderMenu({
  folder,
  isTouch,
}: {
  folder: FolderTreeNode;
  isTouch: boolean;
}) {
  const { begin } = usePagesFolders();
  const trigger = useRef<HTMLButtonElement>(null);
  const isDeepest = folder.depth >= MAX_FOLDER_DEPTH;
  const start = (task: FolderTask) => begin(task, trigger.current);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            ref={trigger}
            type="button"
            variant="ghost"
            size={isTouch ? "icon-touch" : "icon-sm"}
            aria-label={`Folder actions for ${folder.name}`}
          >
            <MoreHorizontal aria-hidden="true" className="size-4" />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          disabled={isDeepest}
          onClick={() => start({ kind: "create", parentId: folder.id })}
        >
          {isDeepest
            ? `New subfolder (${MAX_FOLDER_DEPTH}-level limit)`
            : "New subfolder"}
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => start({ kind: "rename", folderId: folder.id })}
        >
          Rename
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => start({ kind: "moveFolder", folderId: folder.id })}
        >
          Move folder
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          onClick={() => start({ kind: "remove", folderId: folder.id })}
        >
          Remove folder
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FolderRow({
  folder,
  isTouch,
  onOpen,
}: {
  folder: FolderTreeNode;
  isTouch: boolean;
  onOpen: (folderId: string) => void;
}) {
  const { address, canEdit, expansion } = usePagesFolders();
  const isOpen = address.view === folder.id;
  const isExpanded = expansion.isExpanded(folder.id);
  const Chevron = isExpanded ? ChevronDown : ChevronRight;
  const Icon = isOpen ? FolderOpen : Folder;

  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-0.5 rounded-md pe-1",
        folder.depth === 2 && "ps-3.5",
        folder.depth === 3 && "ps-7",
        folder.depth === 4 && "ps-10.5",
        folder.depth >= 5 && "ps-14",
        isOpen ? "bg-accent text-accent-foreground" : "hover:bg-muted/70",
      )}
    >
      {folder.children.length > 0 ? (
        <button
          type="button"
          aria-expanded={isExpanded}
          aria-label={`${isExpanded ? "Collapse" : "Expand"} ${folder.name}`}
          onClick={() => expansion.toggle(folder.id)}
          className={cn(
            "inline-flex shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground",
            FOCUS_RING,
            isTouch ? "size-11" : "size-7",
          )}
        >
          <Chevron aria-hidden="true" className="size-3.5" />
        </button>
      ) : (
        <span
          aria-hidden="true"
          className={cn("shrink-0", isTouch ? "w-5" : "w-4")}
        />
      )}
      <button
        type="button"
        aria-current={isOpen ? "page" : undefined}
        onClick={() => onOpen(folder.id)}
        className={cn(
          "flex min-w-0 flex-1 scroll-my-3 items-center gap-2 rounded-sm px-1.5 text-start text-sm",
          FOCUS_RING,
          isTouch ? "min-h-11 py-2" : "min-h-8 py-1.5",
          isOpen ? "font-medium" : "font-normal",
        )}
      >
        <Icon
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0",
            isOpen ? "text-foreground" : "text-muted-foreground",
          )}
        />
        <bdi className="min-w-0 wrap-anywhere">{folder.name}</bdi>
      </button>
      {canEdit ? <FolderMenu folder={folder} isTouch={isTouch} /> : null}
    </div>
  );
}

export function FolderBranch({
  folders,
  isTouch,
  onOpen,
}: {
  folders: readonly FolderTreeNode[];
  isTouch: boolean;
  onOpen: (folderId: string) => void;
}) {
  const { expansion } = usePagesFolders();

  return (
    <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
      {folders.map((folder) => (
        <li key={folder.id} className="min-w-0">
          <FolderRow folder={folder} isTouch={isTouch} onOpen={onOpen} />
          {folder.children.length > 0 && expansion.isExpanded(folder.id) ? (
            <FolderBranch
              folders={folder.children}
              isTouch={isTouch}
              onOpen={onOpen}
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}
