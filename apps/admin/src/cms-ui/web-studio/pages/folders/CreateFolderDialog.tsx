"use client";

import { useState } from "react";

import {
  MAX_FOLDER_DEPTH,
  validateFolderName,
} from "../../../../cms/folders/name-rules";
import {
  FolderFormDialog,
  FolderNameField,
  FolderParentField,
  TOP_LEVEL,
  useParentChoice,
} from "./folder-dialog-parts";
import type { FolderDialogProps } from "./folder-dialog-parts";
import { useFolderCommand } from "./use-folder-command";

export function CreateFolderDialog({
  siteId,
  library,
  parentId,
  returnFocus,
  onClose,
  onCreated,
}: FolderDialogProps & {
  parentId: string | null;
  onCreated: (folder: { name: string; parentId: string | null }) => void;
}) {
  const command = useFolderCommand(library.refresh);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const parent = useParentChoice(library.tree, parentId ?? TOP_LEVEL);

  async function create() {
    const check = validateFolderName(name);

    if (!check.ok) {
      setNameError(check.error);

      return;
    }

    const chosen = parent.value;

    if (chosen === null) {
      return;
    }

    const target = chosen === TOP_LEVEL ? null : chosen;

    const answer = await command.send((requestKey) => ({
      action: "create",
      siteId,
      requestKey,
      expectedGeneration: library.generation,
      name: check.displayName,
      parentId: target,
    }));

    if (answer.ok) {
      onCreated({ name: check.displayName, parentId: target });
      onClose();
    }
  }

  return (
    <FolderFormDialog
      title={parentId === null ? "New folder" : "New subfolder"}
      submitLabel="Create folder"
      sendingLabel="Creating…"
      command={command}
      changes={parent.changes}
      canSubmit={parent.value !== null}
      returnFocus={returnFocus}
      onSubmit={create}
      onClose={onClose}
    >
      <FolderNameField
        value={name}
        error={nameError}
        placeholder="e.g. Spring campaign"
        onChange={(next) => {
          setName(next);
          setNameError(null);
          command.startOver();
        }}
      />
      <FolderParentField
        parents={parent.parents}
        value={parent.value}
        description={`Folders can nest up to ${MAX_FOLDER_DEPTH} levels.`}
        disabled={command.isSending}
        onChange={(next) => {
          parent.choose(next);
          command.startOver();
        }}
      />
    </FolderFormDialog>
  );
}
