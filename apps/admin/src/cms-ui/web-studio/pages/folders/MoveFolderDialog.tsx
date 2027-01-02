"use client";

import {
  FolderFormDialog,
  FolderParentField,
  TOP_LEVEL,
  useParentChoice,
} from "./folder-dialog-parts";
import type { FolderDialogProps } from "./folder-dialog-parts";
import { useFolderCommand } from "./use-folder-command";
import { useFolderNow } from "./use-folder-now";

export function MoveFolderDialog({
  siteId,
  library,
  folderId,
  returnFocus,
  onClose,
  onMoved,
}: FolderDialogProps & {
  folderId: string;
  onMoved: (folder: { name: string; parentId: string | null }) => void;
}) {
  const command = useFolderCommand(library.refresh);
  const folder = useFolderNow(library, folderId);
  const { now } = folder;
  const parentNow = now?.parentId ?? TOP_LEVEL;
  const parent = useParentChoice(library.tree, null, now);

  async function move() {
    const chosen = parent.value;

    if (!now || chosen === null || chosen === parentNow) {
      return;
    }

    const target = chosen === TOP_LEVEL ? null : chosen;

    const answer = await command.send((requestKey) => ({
      action: "moveFolder",
      siteId,
      requestKey,
      expectedGeneration: library.generation,
      folderId,
      targetParentId: target,
      expectedRevision: now.revision,
    }));

    if (answer.ok) {
      onMoved({ name: now.name, parentId: target });
      onClose();
    }
  }

  return (
    <FolderFormDialog
      title={`Move “${folder.name}”`}
      submitLabel="Move folder"
      sendingLabel="Moving…"
      command={command}
      changes={now ? [...folder.changes, ...parent.changes] : folder.changes}
      canSubmit={
        now !== undefined && parent.value !== null && parent.value !== parentNow
      }
      returnFocus={returnFocus}
      onSubmit={move}
      onClose={onClose}
    >
      <FolderParentField
        parents={parent.parents}
        value={parent.value}
        disabled={command.isSending || now === undefined}
        onChange={(next) => {
          parent.choose(next);
          command.startOver();
        }}
      />
    </FolderFormDialog>
  );
}
