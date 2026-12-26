import { SIGNED_OUT } from "@asym/api/admin/imports-migration/import-words";
import { readDocumentScopeForSend } from "@asym/database/document-scope";
import { watchWaitingChange } from "@asym/database/session-hold";
import type { FileTransferPort } from "@asym/ui/components/primitives/file-drop-zone";

import {
  cancelUpload,
  endsTheUpload,
  nextPart,
  refusalOf,
  sendPart,
  startUpload,
} from "./import-api";

import {
  isUnknownOutcome,
  RefusedWriteError,
} from "@/features/mission-control/route-answer";
import { UnknownOutcomeError } from "@/features/mission-control/unknown-outcome-error";
import { runDetached } from "@/lib/detached";

const REPEATS = 6;
const FIRST_WAIT_MS = 500;
const LONGEST_ANSWER_MS = 120_000;
const LONGEST_PART_MS = 900_000;

interface Session {
  readonly operationId: string;
  uploadId?: string;
  attempt?: {
    readonly signal: AbortSignal;
    readonly sessionEnded: () => boolean;
  };
}

export class FileNotReadAnyMoreError extends Error {
  override name = "FileNotReadAnyMoreError";
}

export interface FileUploads {
  readonly port: FileTransferPort;
  readonly keepOnly: (file: File | null) => void;
  readonly isSending: () => boolean;
}

async function readPart(file: File, from: number, byteLength: number) {
  try {
    return await file.slice(from, from + byteLength).arrayBuffer();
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
  onSending,
  onEnded,
  onArrived,
  onArrivedBeforeCancel,
  onRefused,
}: {
  readonly importId: string;
  readonly revision: number;
  readonly onSending: (uploadId: string | undefined) => void;
  readonly onEnded: () => void;
  readonly onArrived: () => void;
  readonly onArrivedBeforeCancel: (isAnotherStopped: boolean) => void;
  readonly onRefused: (error: Error) => void;
}): FileUploads {
  const sessions = new Map<File, Session>();

  const sessionOf = (file: File) => {
    const session = sessions.get(file) ?? { operationId: crypto.randomUUID() };
    sessions.set(file, session);

    return session;
  };

  const hadArrived = async (file: File) => {
    const uploadId = sessions.get(file)?.uploadId;
    sessions.delete(file);

    if (uploadId === undefined) {
      return false;
    }

    try {
      await cancelUpload(importId, uploadId);

      return false;
    } catch (error) {
      return (
        error instanceof Error && refusalOf(error)?.code === "changed_elsewhere"
      );
    }
  };

  const giveUp = async (file: File) => {
    if (await hadArrived(file)) {
      const others = [...sessions.keys()];
      onArrivedBeforeCancel(others.length > 0);
      await Promise.all(others.map(hadArrived));
    }
  };

  const transfer: FileTransferPort["transfer"] = async (
    file,
    { signal, onProgress, onConnectionLost },
  ) => {
    const session = sessionOf(file);

    const sessionEnded = session.attempt?.signal.aborted
      ? session.attempt.sessionEnded
      : watchWaitingChange();

    session.attempt = { signal, sessionEnded };
    onSending(session.uploadId);
    let sentFrom = -1;
    let furthest = -1;
    let failures = 0;

    const requireCurrentSession = () => {
      signal.throwIfAborted();
      const scope = readDocumentScopeForSend();

      if (sessionEnded() || scope.kind !== "scoped") {
        throw new RefusedWriteError(SIGNED_OUT.happened, 401, null);
      }
    };

    const within = (milliseconds: number) =>
      AbortSignal.any([signal, AbortSignal.timeout(milliseconds)]);

    const ask = async () =>
      session.uploadId === undefined
        ? await startUpload(
            {
              importId,
              operationId: session.operationId,
              expectedRevision: revision,
            },
            file,
            within(LONGEST_ANSWER_MS),
          )
        : await nextPart(importId, session.uploadId, within(LONGEST_ANSWER_MS));

    while (!signal.aborted) {
      try {
        requireCurrentSession();
        const isStart = session.uploadId === undefined;
        const answer = await ask();
        signal.throwIfAborted();

        if (isStart && sessions.get(file) === session) {
          onSending(answer.uploadId);
        }

        session.uploadId = answer.uploadId;

        const { receivedBytes: from, finished, nextPart: place } = answer;

        if (finished || from > furthest) {
          furthest = from;
          failures = 0;
          onProgress({ receivedBytes: from, totalBytes: file.size });
        }

        if (finished) {
          sessions.delete(file);
          onArrived();

          return;
        }

        if (!isStart) {
          if (place === null || from <= sentFrom) {
            throw new UnknownOutcomeError();
          }

          const part = await readPart(file, from, place.byteLength);

          if (part.byteLength !== place.byteLength) {
            throw new UnknownOutcomeError();
          }

          requireCurrentSession();
          sentFrom = from;
          await sendPart(place.address, part, within(LONGEST_PART_MS));
        }
      } catch (error) {
        if (signal.aborted) {
          throw error;
        }

        if (error instanceof FileNotReadAnyMoreError) {
          requireCurrentSession();
          runDetached(giveUp(file));
          onEnded();

          throw error;
        }

        if (!isUnknownOutcome(error)) {
          if (error instanceof Error) {
            if (endsTheUpload(error)) {
              sessions.delete(file);

              if (refusalOf(error)?.code !== "changed_elsewhere") {
                onEnded();
              }
            }

            onRefused(error);
          }

          throw error;
        }

        sentFrom = -1;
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
