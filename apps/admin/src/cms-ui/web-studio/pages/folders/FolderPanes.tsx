"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@asym/ui/components/shadcn/sheet";
import { cn } from "@asym/ui/lib/utils";
import { ChevronDown, Folder, PanelLeft } from "lucide-react";
import { useLayoutEffect, useRef } from "react";

import { FOLDER_HELPER_TEXT } from "../../../../cms/folders/copy";
import { UNFILED_VIEW } from "./folder-view";
import { FolderName, FolderPath } from "./FolderPath";
import { FolderSelectionScope } from "./FolderSelectionScope";
import { FoldersNotice } from "./FoldersNotice";
import { FolderTreeNav } from "./FolderTreeNav";
import { usePagesFolders } from "./pages-folder-context";

function OpenPlace({ isPhone = false }: { isPhone?: boolean }) {
  const { address, library } = usePagesFolders();

  if (address.openFolderId === null) {
    return address.view === UNFILED_VIEW ? "Unfiled" : "All content";
  }

  const folder = library.tree.byId.get(address.openFolderId);

  if (!folder) {
    return "…";
  }

  return isPhone ? (
    <FolderName folder={folder} />
  ) : (
    <FolderPath names={folder.pathSegments} />
  );
}

export function FolderColumn() {
  const { address, column, library, openView } = usePagesFolders();
  const area = useRef<HTMLElement>(null);
  const openId = library.tree.byId.get(address.openFolderId ?? "")?.id;

  useLayoutEffect(() => {
    if (openId !== undefined) {
      area.current
        ?.querySelector('[aria-current="page"]')
        ?.scrollIntoView({ block: "nearest" });
    }
  }, [openId]);

  return (
    <aside
      ref={area}
      id={column.id}
      aria-label="Folders"
      data-folder-rail=""
      className="hidden w-60 shrink-0 lg:sticky lg:top-18 lg:block"
    >
      <Card>
        <CardContent className="max-h-72 overflow-y-auto [@media(min-height:48rem)]:max-h-120 [@media(min-height:56rem)]:max-h-152 [@media(min-height:72rem)]:max-h-216">
          <FolderTreeNav onOpen={openView} />
        </CardContent>
      </Card>
    </aside>
  );
}

function PhoneFolders() {
  const { openView, sheet } = usePagesFolders();

  return (
    <>
      <div className="w-full min-w-0 sm:w-auto lg:hidden">
        <Button
          ref={sheet.buttonRef}
          type="button"
          variant="outline"
          size="multiline"
          className="w-full"
          aria-haspopup="dialog"
          aria-expanded={sheet.isOpen}
          onClick={() => sheet.setIsOpen(true)}
        >
          <span className="flex min-w-0 flex-1 items-center gap-2 text-start">
            <Folder aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 wrap-anywhere">
              {"Folder: "}
              <OpenPlace isPhone />
            </span>
          </span>
          <ChevronDown
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
        </Button>
      </div>
      <Sheet open={sheet.isOpen} onOpenChange={sheet.setIsOpen}>
        <SheetContent
          side="left"
          finalFocus={sheet.finalFocus}
          className="w-11/12 max-w-88 sm:max-w-88"
        >
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4">
            <SheetHeader className="p-0 pb-2">
              <SheetTitle>Folders</SheetTitle>
              <SheetDescription>{FOLDER_HELPER_TEXT}</SheetDescription>
            </SheetHeader>
            <FolderTreeNav
              isTouch
              onOpen={(view) => {
                openView(view);
                sheet.setIsOpen(false);
              }}
            />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

export function FolderListHeader() {
  const { address, column, result } = usePagesFolders();

  return (
    <div className="flex flex-col gap-2">
      <FolderSelectionScope scope={address.scope} />
      <div className="flex min-w-0 items-center gap-3">
        <PhoneFolders />
        <div className="hidden shrink-0 lg:block">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={column.open}
            aria-controls={column.open ? column.id : undefined}
            onClick={column.toggle}
          >
            <PanelLeft aria-hidden="true" />
            Folders
          </Button>
        </div>
        {column.open ? null : (
          <span className="hidden min-w-0 text-sm wrap-anywhere lg:block">
            <OpenPlace />
          </span>
        )}
      </div>
      <FoldersNotice className={column.open ? "lg:hidden" : undefined} />
      <div
        ref={result.ref}
        role="status"
        tabIndex={-1}
        data-folder-status-region=""
        className={cn(
          "rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring",
          result.text === ""
            ? "sr-only"
            : "border bg-muted/40 px-3 py-2 text-sm text-foreground",
        )}
      >
        <span aria-live="polite" aria-atomic="true">
          {result.text}
        </span>
      </div>
    </div>
  );
}
