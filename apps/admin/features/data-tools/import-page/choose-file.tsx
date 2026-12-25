import { FILE_EXTENSIONS } from "@asym/api/admin/imports-migration/import-answers";
import {
  FILE_WORDS,
  sentOf,
  sizeLimit,
} from "@asym/api/admin/imports-migration/import-words";
import {
  checkImportFile,
  importFileTooLargeText,
  importProfiles,
} from "@asym/lib/import/profiles";
import { FileDropZone } from "@asym/ui/components/primitives/file-drop-zone";
import type {
  FileDropZoneWords,
  FileRefusal,
  FileTransferProgress,
  FileTransferWords,
} from "@asym/ui/components/primitives/file-drop-zone";
import { useState } from "react";

import { createFileUploads } from "./file-uploads";
import { refusalOf } from "./import-api";
import type { StepProps } from "./step-props";

const checkSize = (sizeBytes: number) =>
  checkImportFile(
    importProfiles.current("staff-import"),
    { type: "csv", sizeBytes },
    [],
  );

const { limitBytes } = checkSize(0);

const isReadable = ({ fileName }: FileRefusal) =>
  FILE_EXTENSIONS.some((extension) =>
    fileName.toLowerCase().endsWith(extension),
  );

function refusedText(refusals: readonly FileRefusal[]): string {
  const [refusal] = refusals;

  if (refusal === undefined || !isReadable(refusal)) {
    return FILE_WORDS.notReadable;
  }

  const check = checkSize(refusal.fileSize);

  return !check.ok && check.code === "file_too_large"
    ? importFileTooLargeText(check)
    : FILE_WORDS.notReadable;
}

const WORDS: FileDropZoneWords = {
  accepted: FILE_WORDS.accepted,
  limits: sizeLimit(limitBytes),
  drop: FILE_WORDS.drop,
  choose: FILE_WORDS.chooseFile,
  replace: FILE_WORDS.replace,
  remove: FILE_WORDS.cancel,
  chosen: () => FILE_WORDS.chosen,
  removed: () => FILE_WORDS.cancelled,
  refused: refusedText,
};

const sent = ({ receivedBytes, totalBytes }: FileTransferProgress) =>
  sentOf(receivedBytes, totalBytes);

function failedText(cause: unknown): string {
  const refusal = cause instanceof Error ? refusalOf(cause) : undefined;

  return refusal === undefined
    ? FILE_WORDS.notSent
    : `${refusal.error} ${refusal.nextStep}`;
}

const TRANSFER_WORDS: FileTransferWords = {
  progressLabel: FILE_WORDS.sending,
  resume: FILE_WORDS.continue,
  moving: (progress) => `${sent(progress)} ${FILE_WORDS.keepOpen}`,
  disconnected: () => FILE_WORDS.connectionLost,
  reconnected: () => FILE_WORDS.connectionBack,
  finished: () => FILE_WORDS.arrived,
  failed: failedText,
};

export function ChooseFile({
  view,
  onSending,
  onArrived,
  onRefused,
}: Pick<StepProps, "view"> & {
  onSending: (isSending: boolean) => void;
  onArrived: () => void;
  onRefused: (error: Error) => void;
}) {
  const [uploads] = useState(() =>
    createFileUploads({
      importId: view.id,
      revision: view.revision,
      onArrived,
      onRefused,
    }),
  );

  return (
    <div className="max-w-xl">
      <FileDropZone
        aria-label={FILE_WORDS.choose}
        words={WORDS}
        accept={FILE_EXTENSIONS}
        maxSize={limitBytes}
        transfer={{ port: uploads.port, words: TRANSFER_WORDS }}
        onFileChange={(file) => {
          uploads.keepOnly(file);
          onSending(file !== null);
        }}
        shownFileName={view.hidden ? FILE_WORDS.hiddenName : undefined}
      />
    </div>
  );
}
