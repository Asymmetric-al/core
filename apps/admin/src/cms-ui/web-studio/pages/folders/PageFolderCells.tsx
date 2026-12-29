"use client";

import { DataGridColumnHeader } from "@asym/ui/components/reui/data-grid/data-grid-column-header";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { MoreHorizontal } from "lucide-react";
import { useRef } from "react";

import { isString } from "../../../../../lib/value-guards";
import type { JsonBodyObject } from "../../../../../lib/value-guards";
import type { NativeCollectionGridRow } from "../../collections/shared/list-workspace/NativeCollectionGrid";
import { FolderName } from "./FolderPath";
import { usePagesFolders } from "./pages-folder-context";

import type { DataGridColumnDef } from "@asym/ui/components/data-grid-panel";

const idOf = (doc: JsonBodyObject) => (isString(doc.id) ? doc.id : "");

const textOf = (doc: JsonBodyObject, field: "slug" | "title") => {
  const value = doc[field];

  return isString(value) && value.trim() !== "" ? value : null;
};

function PagePlaceName({ pageId }: { pageId: string }) {
  const place = usePagesFolders().library.placeOf(pageId);

  if (!place) {
    return (
      <span className="text-muted-foreground">
        {place === null ? "Unfiled" : "—"}
      </span>
    );
  }

  return (
    <span
      title={place.pathLabel}
      className="line-clamp-2 max-w-44 wrap-anywhere"
    >
      <FolderName folder={place} />
    </span>
  );
}

export const folderColumn: DataGridColumnDef<NativeCollectionGridRow> = {
  id: "_libraryFolder",
  accessorFn: (row) => row.id,
  header: ({ column }) => (
    <DataGridColumnHeader column={column} title="Folder" />
  ),
  cell: ({ row }) => <PagePlaceName pageId={row.original.id} />,
  enableSorting: false,
  enableHiding: false,
  size: 160,
  meta: { headerTitle: "Folder" },
};

export function PageFolderLine({ doc }: { doc: JsonBodyObject }) {
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-xs">
      <span className="shrink-0">Folder</span>
      <span className="min-w-0 text-foreground">
        <PagePlaceName pageId={idOf(doc)} />
      </span>
    </span>
  );
}

export function PageRowMenu({ doc }: { doc: JsonBodyObject }) {
  const { begin, canMovePages, library } = usePagesFolders();
  const trigger = useRef<HTMLButtonElement>(null);
  const id = idOf(doc);

  if (!canMovePages || library.placeOf(id) === undefined) {
    return null;
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            ref={trigger}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Actions for ${textOf(doc, "title") ?? "Untitled"}`}
            className="min-h-9 min-w-9 sm:size-8"
          >
            <MoreHorizontal aria-hidden="true" className="size-4" />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          onClick={() =>
            begin(
              { kind: "place", pages: [{ id, slug: textOf(doc, "slug") }] },
              trigger.current,
            )
          }
        >
          Move to folder
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
