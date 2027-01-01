"use client";

import { useSelection } from "@payloadcms/ui";
import { use } from "react";

import {
  PageAddressContext,
  pageListAddress,
} from "../../collections/shared/list-workspace/page-addresses";
import type { PageAddressRow } from "../../collections/shared/list-workspace/page-addresses";
import { PagePublicationContext } from "../../collections/shared/list-workspace/page-publication";

import { CreateFolderDialog } from "./CreateFolderDialog";
import type { FolderDialogProps } from "./folder-dialog-parts";
import { UNFILED_VIEW } from "./folder-view";
import { FolderPickerDialog } from "./FolderPickerDialog";
import { MoveFolderDialog } from "./MoveFolderDialog";
import { usePagesFolders } from "./pages-folder-context";
import type { FolderTask } from "./pages-folder-context";
import { RemoveFolderDialog } from "./RemoveFolderDialog";
import { RenameFolderDialog } from "./RenameFolderDialog";

const itemsInWords = (count: number) =>
  count === 1 ? "1 item" : `${count} items`;

export type FolderChange = {
  text: string;
  focus: "invoker" | "result";
  nextScope?: string;
};

export function FolderDialogs({
  task,
  listedPages,
  showsAllFolders,
  onChanged,
  onRemoved,
  ...dialog
}: Pick<FolderDialogProps, "onClose" | "returnFocus"> & {
  task: FolderTask | null;
  listedPages: readonly PageAddressRow[];
  showsAllFolders: boolean;
  onChanged: (change: FolderChange) => void;
  onRemoved: (folderId: string, aboveId: string | null) => string;
}) {
  const { address, expansion, library } = usePagesFolders();
  const { selected, setSelection } = useSelection();

  if (task === null || library.siteId === null) {
    return null;
  }

  const shared = { ...dialog, library, siteId: library.siteId };

  if (task.kind === "create") {
    return (
      <CreateFolderDialog
        {...shared}
        parentId={task.parentId}
        onCreated={({ name, parentId }) => {
          expansion.reveal(parentId);
          onChanged({ text: `Created folder “${name}”.`, focus: "invoker" });
        }}
      />
    );
  }

  if (task.kind === "rename") {
    return (
      <RenameFolderDialog
        {...shared}
        folderId={task.folderId}
        onRenamed={(name) =>
          onChanged({
            text: `Renamed folder to “${name}”.`,
            focus: "invoker",
          })
        }
      />
    );
  }

  if (task.kind === "moveFolder") {
    return (
      <MoveFolderDialog
        {...shared}
        folderId={task.folderId}
        onMoved={({ name, parentId }) => {
          expansion.reveal(parentId);
          const destination = parentId ? library.tree.byId.get(parentId) : null;

          const place = destination
            ? `“${destination.pathLabel}”`
            : "the top level";

          onChanged({
            text: `Moved folder “${name}” to ${place}.`,
            focus: "result",
          });
        }}
      />
    );
  }

  if (task.kind === "remove") {
    return (
      <RemoveFolderDialog
        {...shared}
        folderId={task.folderId}
        onRemoved={({ name, aboveId }) =>
          onChanged({
            text: `Removed folder “${name}”.`,
            focus: "result",
            nextScope: onRemoved(task.folderId, aboveId),
          })
        }
      />
    );
  }

  const row =
    task.pages.length === 1
      ? listedPages.find(({ id }) => id === task.pages[0])
      : null;

  const publication = use(PagePublicationContext);
  const drafts = use(PageAddressContext);

  return (
    <FolderPickerDialog
      {...shared}
      address={row ? pageListAddress(row, publication, drafts).path : null}
      pages={task.pages}
      onMoved={({ folder, pageIds }) => {
        const place = folder ? `“${folder.name}”` : "Unfiled";

        const staysInView =
          showsAllFolders || address.view === (folder?.id ?? UNFILED_VIEW);

        if (task.fromSelection || !staysInView) {
          for (const id of pageIds) {
            if (selected.get(id)) {
              setSelection(id);
            }
          }
        }

        onChanged({
          text: `Moved ${itemsInWords(pageIds.length)} to ${place}.`,
          focus: task.fromSelection || !staysInView ? "result" : "invoker",
        });
      }}
    />
  );
}
