"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { cn } from "@asym/ui/lib/utils";
import { FolderPlus, Inbox, Layers, Search } from "lucide-react";
import { useId } from "react";

import { filterFolderNodes } from "./folder-api";
import { ALL_FOLDERS_VIEW, UNFILED_VIEW } from "./folder-view";
import type { SelectedFolderView } from "./folder-view";
import { FolderBranch } from "./FolderBranch";
import { FoldersNotice } from "./FoldersNotice";
import { usePagesFolders } from "./pages-folder-context";

const WHOLE_VIEWS = [
  { view: ALL_FOLDERS_VIEW, label: "All content", Icon: Layers },
  { view: UNFILED_VIEW, label: "Unfiled", Icon: Inbox },
];

type FolderTreeNavProps = {
  isTouch?: boolean;
  onOpen: (view: SelectedFolderView) => void;
};

function WebsiteChoice() {
  const { library, openSite, sites } = usePagesFolders();
  const id = useId();
  const items = sites.map((site) => ({ value: site.id, label: site.label }));

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        Website
      </Label>
      <Select
        items={items}
        value={library.siteId}
        onValueChange={(next) => {
          if (next !== null) {
            openSite(next);
          }
        }}
      >
        <SelectTrigger id={id} className="w-full" size="sm">
          <SelectValue placeholder="Choose website" />
        </SelectTrigger>
        <SelectContent>
          {items.map((site) => (
            <SelectItem key={site.value} value={site.value}>
              {site.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function FilterAndNew({ isTouch }: { isTouch: boolean }) {
  const { begin, canEdit, expansion, library } = usePagesFolders();

  return (
    <div className="flex items-center gap-2">
      <div className="relative min-w-0 flex-1">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          value={expansion.filter}
          onChange={(event) => expansion.setFilter(event.target.value)}
          placeholder="Filter…"
          aria-label="Filter folders"
          className={cn("ps-8 text-sm", isTouch ? "h-11" : "h-8")}
        />
      </div>
      {canEdit ? (
        <Button
          type="button"
          variant="outline"
          size={isTouch ? "default" : "sm"}
          className={cn("shrink-0", isTouch ? "min-h-11" : "")}
          aria-label="New folder"
          disabled={library.siteId === null || library.isLoading}
          onClick={(event) =>
            begin({ kind: "create", parentId: null }, event.currentTarget)
          }
        >
          <FolderPlus aria-hidden="true" className="size-4" />
          New
        </Button>
      ) : null}
    </div>
  );
}

function FolderList({ isTouch = false, onOpen }: FolderTreeNavProps) {
  const { expansion, library } = usePagesFolders();
  const { roots } = library.tree;
  const { nodes } = filterFolderNodes(roots, expansion.filter);

  if (nodes.length > 0) {
    return <FolderBranch folders={nodes} isTouch={isTouch} onOpen={onOpen} />;
  }

  if (library.isLoading) {
    return (
      <div
        role="group"
        aria-busy="true"
        aria-label="Loading folders"
        className="flex flex-col gap-2 px-1 py-2"
      >
        <Skeleton className="h-7 w-full" />
        <Skeleton className="h-7 w-4/5" />
        <Skeleton className="h-7 w-3/5" />
      </div>
    );
  }

  if (library.failure) {
    return null;
  }

  return (
    <p className="px-2 py-3 text-xs text-muted-foreground">
      {roots.length > 0
        ? "No matching folders."
        : "No folders yet. Organize pages and articles without changing your website."}
    </p>
  );
}

export function FolderTreeNav({ isTouch = false, onOpen }: FolderTreeNavProps) {
  const { address, sites } = usePagesFolders();

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {sites.length > 1 ? <WebsiteChoice /> : null}
      <FilterAndNew isTouch={isTouch} />
      <FoldersNotice />
      <nav aria-label="Content folders" className="flex min-w-0 flex-col gap-1">
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {WHOLE_VIEWS.map(({ view, label, Icon }) => (
            <li key={view}>
              <button
                type="button"
                aria-current={address.view === view ? "page" : undefined}
                onClick={() => onOpen(view)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 text-start text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  isTouch ? "min-h-11 py-2" : "min-h-8 py-1.5",
                  address.view === view
                    ? "bg-accent font-medium text-accent-foreground"
                    : "hover:bg-muted/70",
                )}
              >
                <Icon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground"
                />
                {label}
              </button>
            </li>
          ))}
        </ul>
        <div className="my-1 border-t" />
        <FolderList isTouch={isTouch} onOpen={onOpen} />
      </nav>
    </div>
  );
}
