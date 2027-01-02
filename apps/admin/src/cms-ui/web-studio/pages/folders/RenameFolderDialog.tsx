"use client";

import { useState } from "react";

import { validateFolderName } from "../../../../cms/folders/name-rules";
import { FolderFormDialog, FolderNameField } from "./folder-dialog-parts";
import type { FolderDialogProps } from "./folder-dialog-parts";
import { useFolderCommand } from "./use-folder-command";
import { useFolderNow } from "./use-folder-now";

export function RenameFolderDialog({
  siteId,
  library,
  folderId,
  returnFocus,
  onClose,
  onRenamed,
}: FolderDialogProps & {
  folderId: string;
  onRenamed: (name: string) => void;
}) {
  const command = useFolderCommand(library.refresh);
  const folder = useFolderNow(library, folderId);
  const [name, setName] = useState(folder.name);
  const [nameError, setNameError] = useState<string | null>(null);

  async function rename() {
    const check = validateFolderName(name);

    if (!check.ok) {
      setNameError(check.error);

      return;
    }

    const { now } = folder;

    if (!now) {
      return;
    }

    const answer = await command.send((requestKey) => ({
      action: "rename",
      siteId,
      requestKey,
      expectedGeneration: library.generation,
      folderId,
      name: check.displayName,
      expectedRevision: now.revision,
    }));

    if (answer.ok) {
      onRenamed(check.displayName);
      onClose();
    }
  }

  return (
    <FolderFormDialog
      title="Rename folder"
      submitLabel="Save name"
      sendingLabel="Saving…"
      command={command}
      changes={folder.changes}
      canSubmit={folder.now !== undefined}
      returnFocus={returnFocus}
      onSubmit={rename}
      onClose={onClose}
    >
      <FolderNameField
        value={name}
        error={nameError}
        onChange={(next) => {
          setName(next);
          setNameError(null);
          command.startOver();
        }}
      />
    </FolderFormDialog>
  );
}
