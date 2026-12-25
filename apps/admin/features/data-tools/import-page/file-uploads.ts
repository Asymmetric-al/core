import { PART_BYTES } from "@asym/api/admin/imports-migration/import-answers";
import type { FileTransferPort } from "@asym/ui/components/primitives/file-drop-zone";

import { cancelUpload, refusalOf, sendPart, startUpload } from "./import-api";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";
import { runDetached } from "@/lib/detached";

const REPEATS = 6;
const FIRST_WAIT_MS = 500;
const LONGEST_ANSWER_MS = 120_000;

interface Session {
  readonly operationId: string;
  uploadId?: string;
}

export interface FileUploads {
  readonly port: FileTransferPort;
  readonly keepOnly: (file: File | null) => void;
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
  onRefused,
}: {
  readonly importId: string;
  readonly revision: number;
  readonly onArrived: () => void;
  readonly onRefused: (error: Error) => void;
}): FileUploads {
  const sessions = new Map<File, Session>();

  const sessionOf = (file: File) => {
    const session = sessions.get(file) ?? { operationId: crypto.randomUUID() };
    sessions.set(file, session);

    return session;
  };

  const transfer: FileTransferPort["transfer"] = async (
    file,
    { signal, onProgress, onConnectionLost },
  ) => {
    const session = sessionOf(file);
    let from: number | undefined;
    let failures = 0;

    const sendNext = async () => {
      const within = AbortSignal.any([
        signal,
        AbortSignal.timeout(LONGEST_ANSWER_MS),
      ]);

      return from === undefined || session.uploadId === undefined
        ? await startUpload(
            {
              importId,
              operationId: session.operationId,
              expectedRevision: revision,
            },
            file,
            within,
          )
        : await sendPart(
            importId,
            session.uploadId,
            from,
            file.slice(from, from + PART_BYTES),
            within,
          );
    };

    while (!signal.aborted) {
      try {
        const sent = await sendNext();
        session.uploadId = sent.uploadId;
        from = sent.receivedBytes;
        failures = 0;
        onProgress({ receivedBytes: from, totalBytes: file.size });

        if (sent.finished) {
          sessions.delete(file);
          onArrived();

          return;
        }
      } catch (error) {
        if (signal.aborted) {
          throw error;
        }

        if (!isUnknownOutcome(error)) {
          if (error instanceof Error) {
            if (refusalOf(error)?.code !== "sign_in_needed") {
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
    keepOnly: (kept) => {
      for (const [file, { uploadId }] of sessions) {
        if (file !== kept) {
          sessions.delete(file);

          if (uploadId !== undefined) {
            runDetached(
              cancelUpload(importId, uploadId).catch(() => undefined),
            );
          }
        }
      }
    },
  };
}
