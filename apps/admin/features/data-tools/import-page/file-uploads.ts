import { PART_BYTES } from "@asym/api/admin/imports-migration/import-answers";
import type { FileTransferPort } from "@asym/ui/components/primitives/file-drop-zone";

import {
  cancelUpload,
  endsTheUpload,
  refusalOf,
  sendPart,
  startUpload,
} from "./import-api";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";
import { UnknownOutcomeError } from "@/features/mission-control/unknown-outcome-error";
import { runDetached } from "@/lib/detached";

const REPEATS = 6;
const FIRST_WAIT_MS = 500;
const LONGEST_ANSWER_MS = 120_000;

interface Session {
  readonly operationId: string;
  uploadId?: string;
}

export class FileNotReadAnyMoreError extends Error {
  override name = "FileNotReadAnyMoreError";
}

export interface FileUploads {
  readonly port: FileTransferPort;
  readonly keepOnly: (file: File | null) => void;
  readonly isSending: () => boolean;
}

async function readPart(file: File, from: number) {
  try {
    return await file.slice(from, from + PART_BYTES).arrayBuffer();
  } catch {
    throw new FileNotReadAnyMoreError();
  }
}

async function untilOnline(milliseconds: number, signal: AbortSignal) {
  await new Promise<void>((resolve) => {
    const done = new AbortController();

    const end = () => {
      done.abort();
      resolve();
    };

    const timer = setTimeout(() => {
      if (navigator.onLine) {
        end();
      }
    }, milliseconds);

    done.signal.addEventListener("abort", () => {
      clearTimeout(timer);
    });
    globalThis.addEventListener("online", end, { signal: done.signal });
    signal.addEventListener("abort", end, { signal: done.signal });
  });
}

export function createFileUploads({
  importId,
  revision,
  onArrived,
  onArrivedBeforeCancel,
  onRefused,
}: {
  readonly importId: string;
  readonly revision: number;
  readonly onArrived: () => void;
  readonly onArrivedBeforeCancel: () => void;
  readonly onRefused: (error: Error) => void;
}): FileUploads {
  const sessions = new Map<File, Session>();

  const sessionOf = (file: File) => {
    const session = sessions.get(file) ?? { operationId: crypto.randomUUID() };
    sessions.set(file, session);

    return session;
  };

  const giveUp = async (file: File) => {
    const uploadId = sessions.get(file)?.uploadId;
    sessions.delete(file);

    if (uploadId === undefined) {
      return;
    }

    try {
      await cancelUpload(importId, uploadId);
    } catch (error) {
      if (
        error instanceof Error &&
        refusalOf(error)?.code === "changed_elsewhere"
      ) {
        onArrivedBeforeCancel();
      }
    }
  };

  const transfer: FileTransferPort["transfer"] = async (
    file,
    { signal, onProgress, onConnectionLost },
  ) => {
    const session = sessionOf(file);
    let from: number | undefined;
    let furthest = -1;
    let failures = 0;

    const within = () =>
      AbortSignal.any([signal, AbortSignal.timeout(LONGEST_ANSWER_MS)]);

    const sendNext = async () => {
      if (from === undefined || session.uploadId === undefined) {
        return await startUpload(
          {
            importId,
            operationId: session.operationId,
            expectedRevision: revision,
          },
          file,
          within(),
        );
      }

      const part = await readPart(file, from);

      const sent = await sendPart(
        importId,
        session.uploadId,
        from,
        part,
        within(),
      );

      if (!sent.finished && sent.receivedBytes <= from) {
        throw new UnknownOutcomeError();
      }

      return sent;
    };

    while (!signal.aborted) {
      try {
        const sent = await sendNext();
        session.uploadId = sent.uploadId;
        from = sent.receivedBytes;

        if (sent.finished || from > furthest) {
          furthest = from;
          failures = 0;
          onProgress({ receivedBytes: from, totalBytes: file.size });
        }

        if (sent.finished) {
          sessions.delete(file);
          onArrived();

          return;
        }
      } catch (error) {
        if (signal.aborted) {
          throw error;
        }

        if (error instanceof FileNotReadAnyMoreError) {
          runDetached(giveUp(file));

          throw error;
        }

        if (!isUnknownOutcome(error)) {
          if (error instanceof Error) {
            if (endsTheUpload(error)) {
              sessions.delete(file);
            }

            onRefused(error);
          }

          throw error;
        }

        from = undefined;
        failures += 1;
        onConnectionLost();

        if (failures > REPEATS) {
          throw error;
        }

        await untilOnline(FIRST_WAIT_MS * 2 ** (failures - 1), signal);
      }
    }
  };

  return {
    port: { transfer },
    isSending: () => sessions.size > 0,
    keepOnly: (kept) => {
      for (const file of sessions.keys()) {
        if (file !== kept) {
          runDetached(giveUp(file));
        }
      }
    },
  };
}
