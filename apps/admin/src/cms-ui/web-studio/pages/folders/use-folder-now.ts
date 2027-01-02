"use client";

import { useState } from "react";

import type { FolderTreeNode } from "./folder-api";
import type { LibraryFolders } from "./use-library-folders";

function placeInWords(folder: FolderTreeNode, { tree }: LibraryFolders) {
  const parent = folder.parentId ? tree.byId.get(folder.parentId) : null;

  return parent ? `inside “${parent.name}”` : "at the top level";
}

export function useFolderNow(library: LibraryFolders, folderId: string) {
  const now = library.tree.byId.get(folderId);
  const [atOpening] = useState(now);
  const name = now?.name ?? atOpening?.name ?? "";

  if (!now || !atOpening) {
    return { now, name, changes: [`“${name}” is no longer there.`] };
  }

  return {
    now,
    name,
    changes: [
      ...(now.name === atOpening.name
        ? []
        : [`This folder is now called “${now.name}”.`]),
      ...(now.parentId === atOpening.parentId
        ? []
        : [`This folder is now ${placeInWords(now, library)}.`]),
    ],
  };
}
