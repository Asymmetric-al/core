"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { useSelection } from "@payloadcms/ui";
import { FolderInput } from "lucide-react";

import { MAX_BULK_MOVE_ITEMS } from "../../../../cms/folders/name-rules";
import { usePagesFolders } from "./pages-folder-context";

export function MovePagesButton() {
  const { begin, canMovePages, library } = usePagesFolders();
  const selection = useSelection();
  const selected = selection.selectedIDs.map(String);
  const movable = selected.filter((id) => library.placeOf(id) !== undefined);

  if (!canMovePages || selected.length === 0) {
    return null;
  }

  if (movable.length === 0) {
    return library.isFresh ? (
      <span className="text-xs text-muted-foreground">
        Only pages and articles of this website can go in a folder.
      </span>
    ) : null;
  }

  const count =
    movable.length === selected.length
      ? `${movable.length} items`
      : `${movable.length} of ${selected.length} items`;

  const tooMany = movable.length > MAX_BULK_MOVE_ITEMS;

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={tooMany}
      title={tooMany ? "Select up to 100 items to move at once." : undefined}
      onClick={(event) =>
        begin(
          {
            kind: "place",
            pages: movable.map((id) => ({ id, slug: null })),
            clearSelection: () => selection.toggleAll(),
          },
          event.currentTarget,
        )
      }
    >
      <FolderInput aria-hidden="true" className="size-4" />
      {selected.length === 1 ? "Move to folder" : `Move ${count}`}
    </Button>
  );
}
