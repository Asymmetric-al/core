"use client";

import { createContext, use } from "react";

import type { RefObject } from "react";

import type { StudioSite } from "../../sites/studio-sites";
import type { SelectedFolderView } from "./folder-view";
import type { PickerPage } from "./FolderPickerDialog";
import type { FolderAddress } from "./use-folder-address";
import type { FolderColumnState } from "./use-folder-column";
import type { FolderExpansion } from "./use-folder-expansion";
import type { LibraryFolders } from "./use-library-folders";
import type { ResultLine } from "./use-result-line";

export type FolderTask =
  | { kind: "create"; parentId: string | null }
  | { kind: "moveFolder"; folderId: string }
  | { kind: "remove"; folderId: string }
  | { kind: "rename"; folderId: string }
  | {
      kind: "place";
      pages: readonly PickerPage[];
      clearSelection?: () => void;
    };

export type PagesFolders = {
  address: FolderAddress;
  library: LibraryFolders;
  column: FolderColumnState;
  expansion: FolderExpansion;
  result: ResultLine;
  sites: readonly StudioSite[];
  canEdit: boolean;
  canCreatePages: boolean;
  canMovePages: boolean;
  sheet: {
    isOpen: boolean;
    setIsOpen: (isOpen: boolean) => void;
    buttonRef: RefObject<HTMLButtonElement | null>;
    finalFocus: () => HTMLElement | false | null;
  };
  begin: (task: FolderTask, invoker: HTMLElement | null) => void;
  openView: (view: SelectedFolderView) => void;
  openSite: (siteId: string) => void;
  searchEverywhere: (all: boolean) => void;
};

export const PagesFolderContext = createContext<PagesFolders | null>(null);

export function usePagesFolders(): PagesFolders {
  const folders = use(PagesFolderContext);

  if (!folders) {
    throw new Error("The folder screens need their Pages list.");
  }

  return folders;
}
