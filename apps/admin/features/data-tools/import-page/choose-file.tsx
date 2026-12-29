import { FILE_EXTENSIONS } from "@asym/api/admin/imports-migration/import-answers";
import {
  FILE_WORDS,
  PAGE_WORDS,
  sentOf,
  sizeLimits,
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

import { displayFileName } from "./display-file-name";
import { createFileUploads, FileNotReadAnyMoreError } from "./file-uploads";
import type { FileUploads } from "./file-uploads";
import { endsTheUpload, refusalOf } from "./import-api";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";
import type { StepProps } from "./step-props";

const typeOf = (fileName: string) =>
  fileName.toLowerCase().endsWith(".xlsx") ? "xlsx" : "csv";

const profile = importProfiles.current("staff-import");

const checkSize = (type: "csv" | "xlsx", sizeBytes: number) =>
  checkImportFile(profile, { type, sizeBytes }, []);

const { limitBytes } = checkSize("csv", 0);

const OTHER_SPREADSHEETS = /\.(?:ods|xls|xlsb|xlsm|xltm|xltx)$/iu;

const isReadable = ({ fileName }: FileRefusal) =>
  FILE_EXTENSIONS.some((extension) =>
    fileName.toLowerCase().endsWith(extension),
  );

const tooLarge = (fileName: string, sizeBytes: number) => {
  const check = checkSize(typeOf(fileName), sizeBytes);

  return !check.ok && check.code === "file_too_large"
    ? importFileTooLargeText(check)
    : null;
};

function refusedText(
  refusals: readonly FileRefusal[],
  isAnotherTaken: boolean,
): string {
  const [refusal] = refusals;

  if (refusals.length > 1 || isAnotherTaken) {
    return FILE_WORDS.oneFile;
  }

  if (refusal === undefined || !isReadable(refusal)) {
    return refusal !== undefined && OTHER_SPREADSHEETS.test(refusal.fileName)
      ? FILE_WORDS.otherSpreadsheet
      : FILE_WORDS.notReadable;
  }

  return tooLarge(refusal.fileName, refusal.fileSize) ?? FILE_WORDS.notReadable;
}

const WORDS: FileDropZoneWords = {
  accepted: FILE_WORDS.accepted,
  limits: sizeLimits(
    limitBytes,
    checkSize("xlsx", 0).limitBytes,
    profile.bounds.maxRows,
  ),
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

  if (
    code === "excel_file_too_large" ||
    code === "file_too_large" ||
    code === "import_not_found"
  ) {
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

  const [displayName, setName] = useState("");

  const chosen = view.prepared?.maySeeFileName
    ? displayName
    : FILE_WORDS.chosen;

  return (
    <div className="max-w-xl">
      <FileDropZone
        aria-label={FILE_WORDS.choose}
        words={WORDS}
        accept={FILE_EXTENSIONS}
        validate={({ name, size }) => tooLarge(name, size)}
        transfer={{ port: uploads.port, words: TRANSFER_WORDS }}
        onFileChange={(file) => {
          setName(displayFileName(file?.name ?? ""));
          uploads.keepOnly(file);

          if (file === null) {
            onEnded();
          }
        }}
        shownFileName={view.hidden ? FILE_WORDS.hiddenName : chosen}
      />
    </div>
  );
}
