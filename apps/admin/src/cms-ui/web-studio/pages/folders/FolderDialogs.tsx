"use client";

import { useSelection } from "@payloadcms/ui";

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
  showsAllFolders,
  onChanged,
  onRemoved,
  ...dialog
}: Pick<FolderDialogProps, "onClose" | "returnFocus"> & {
  task: FolderTask | null;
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
          onChanged({ text: `Moved folder “${name}”.`, focus: "result" });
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

  return (
    <FolderPickerDialog
      {...shared}
      pages={task.pages}
      onMoved={({ folder, count }) => {
        const place = folder ? `“${folder.name}”` : "Unfiled";

        const staysInView =
          showsAllFolders || address.view === (folder?.id ?? UNFILED_VIEW);

        if (!staysInView) {
          for (const id of task.pages) {
            if (selected.get(id)) {
              setSelection(id);
            }
          }
        }

        onChanged({
          text: `Moved ${itemsInWords(count)} to ${place}.`,
          focus: task.fromSelection || !staysInView ? "result" : "invoker",
        });
      }}
    />
  );
}
