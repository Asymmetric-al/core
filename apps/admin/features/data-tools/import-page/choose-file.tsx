import {
  FILE_EXTENSIONS,
  REQUEST_FILE_BYTES,
} from "@asym/api/admin/imports-migration/import-answers";
import {
  FILE_WORDS,
  sizeLimit,
} from "@asym/api/admin/imports-migration/import-words";
import { FileDropZone } from "@asym/ui/components/primitives/file-drop-zone";
import type { FileDropZoneWords } from "@asym/ui/components/primitives/file-drop-zone";
import { useState } from "react";

import { sendFile } from "./import-api";
import { SubmitButton } from "./parts";
import type { StepProps } from "./step-props";

const WORDS: FileDropZoneWords = {
  accepted: FILE_WORDS.accepted,
  limits: sizeLimit(REQUEST_FILE_BYTES),
  drop: FILE_WORDS.drop,
  choose: FILE_WORDS.chooseFile,
  replace: FILE_WORDS.replace,
  remove: FILE_WORDS.remove,
  chosen: () => FILE_WORDS.chosen,
  removed: () => FILE_WORDS.removed,
  refused: (refusals) =>
    refusals.some(({ fileSize }) => fileSize > REQUEST_FILE_BYTES)
      ? FILE_WORDS.tooLarge
      : FILE_WORDS.notReadable,
};

export function ChooseFile({ view, busy, change }: StepProps) {
  const [file, setFile] = useState<File | null>(null);

  return (
    <form
      className="flex max-w-xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();

        if (busy || file === null) {
          return;
        }

        change({
          same: `file/${view.revision}/${file.name}/${file.size}/${file.lastModified}`,
          carryOut: async (operationId) =>
            await sendFile(
              {
                importId: view.id,
                operationId: operationId(0),
                expectedRevision: view.revision,
              },
              file,
            ),
        });
      }}
    >
      <FileDropZone
        aria-label={FILE_WORDS.choose}
        words={WORDS}
        accept={FILE_EXTENSIONS}
        maxSize={REQUEST_FILE_BYTES}
        onFileChange={setFile}
        shownFileName={view.hidden ? FILE_WORDS.hiddenName : undefined}
      />
      {file === null ? null : (
        <SubmitButton busy={busy} busyText={FILE_WORDS.sending}>
          {FILE_WORDS.use}
        </SubmitButton>
      )}
    </form>
  );
}
