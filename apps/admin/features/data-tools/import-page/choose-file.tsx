import { FILE_EXTENSIONS } from "@asym/api/admin/imports-migration/import-answers";
import {
  FILE_WORDS,
  PAGE_WORDS,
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
import { registerUnsavedWork } from "@asym/database/unsaved-work";
import { useEffect, useState } from "react";

import { createFileUploads, FileNotReadAnyMoreError } from "./file-uploads";
import type { FileUploads } from "./file-uploads";
import { endsTheUpload, refusalOf } from "./import-api";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";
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

function refusedText(
  refusals: readonly FileRefusal[],
  isAnotherTaken: boolean,
): string {
  const [refusal] = refusals;

  if (refusals.length > 1 || isAnotherTaken) {
    return FILE_WORDS.oneFile;
  }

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
  if (cause instanceof FileNotReadAnyMoreError) {
    return FILE_WORDS.notReadAnyMore;
  }

  const refusal = cause instanceof Error ? refusalOf(cause) : undefined;

  if (refusal !== undefined) {
    return `${refusal.error} ${refusal.nextStep}`;
  }

  if (!isUnknownOutcome(cause)) {
    return PAGE_WORDS.notDone;
  }

  return navigator.onLine ? FILE_WORDS.notSent : FILE_WORDS.notSentOffline;
}

function resumeText(cause: unknown): string | null {
  if (cause instanceof FileNotReadAnyMoreError) {
    return null;
  }

  const code = cause instanceof Error ? refusalOf(cause)?.code : undefined;

  if (code === "file_too_large" || code === "import_not_found") {
    return null;
  }

  return cause instanceof Error && endsTheUpload(cause)
    ? FILE_WORDS.sendAgain
    : FILE_WORDS.continue;
}

const TRANSFER_WORDS: FileTransferWords = {
  progressLabel: FILE_WORDS.sending,
  resume: resumeText,
  moving: (progress) => `${sent(progress)} ${FILE_WORDS.stayHere}`,
  disconnected: () =>
    navigator.onLine ? FILE_WORDS.cantSendNow : FILE_WORDS.connectionLost,
  reconnected: () => FILE_WORDS.goesOn,
  finished: () => FILE_WORDS.arrived,
  failed: failedText,
};

export function ChooseFile({
  view,
  onSending,
  onEnded,
  onArrived,
  onArrivedBeforeCancel,
  onRefused,
}: Pick<StepProps, "view"> & {
  onSending: (uploads: FileUploads, uploadId: string | undefined) => void;
  onEnded: () => void;
  onArrived: () => void;
  onArrivedBeforeCancel: (isAnotherStopped: boolean) => void;
  onRefused: (error: Error) => void;
}) {
  const [uploads] = useState(() => {
    const created: FileUploads = createFileUploads({
      importId: view.id,
      revision: view.revision,
      onSending: (uploadId) => {
        onSending(created, uploadId);
      },
      onEnded,
      onArrived,
      onArrivedBeforeCancel,
      onRefused,
    });

    return created;
  });

  useEffect(() => registerUnsavedWork(uploads.isSending), [uploads]);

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

          if (file === null) {
            onEnded();
          }
        }}
        shownFileName={view.hidden ? FILE_WORDS.hiddenName : undefined}
      />
    </div>
  );
}
