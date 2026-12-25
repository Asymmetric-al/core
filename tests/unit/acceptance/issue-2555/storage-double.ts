import { vi } from "vitest";

import type {
  RetentionStorage,
  StoredFile,
} from "../../../../packages/api/src/admin/imports-migration/retention-ports";

export function storageDouble(...files: readonly string[]) {
  const stored = new Set(files);
  const holds = new Map<string, Set<string>>();

  const answers = {
    deletes: true,
    refuses: false,
    unreachable: false,
    appliesHolds: true,
    removesHolds: true,
  };

  const held = (fileId: string) => (holds.get(fileId)?.size ?? 0) > 0;

  const remove = (fileId: string) => {
    if (held(fileId)) {
      throw new Error("storage_file_is_held");
    }

    stored.delete(fileId);
  };

  const storage = {
    delete: vi.fn(async ({ fileId }: StoredFile) => {
      await Promise.resolve();

      if (answers.refuses) {
        throw new Error("storage_refused");
      }

      if (answers.deletes) {
        remove(fileId);
      }
    }),
    isGone: vi.fn(async ({ fileId }: StoredFile) => {
      await Promise.resolve();

      if (answers.unreachable) {
        throw new Error("storage_unreachable");
      }

      return !stored.has(fileId);
    }),
    applyHold: vi.fn(async ({ fileId }: StoredFile, holdId: string) => {
      await Promise.resolve();

      if (answers.refuses) {
        throw new Error("storage_refused");
      }

      if (answers.appliesHolds) {
        holds.set(fileId, new Set([...(holds.get(fileId) ?? []), holdId]));
      }
    }),
    removeHold: vi.fn(async ({ fileId }: StoredFile, holdId: string) => {
      await Promise.resolve();

      if (answers.removesHolds) {
        holds.get(fileId)?.delete(holdId);
      }
    }),
    isHeld: vi.fn(async ({ fileId }: StoredFile, holdId: string) => {
      await Promise.resolve();

      if (answers.unreachable) {
        throw new Error("storage_unreachable");
      }

      return holds.get(fileId)?.has(holdId) === true;
    }),
  } satisfies RetentionStorage;

  return {
    storage,
    stored,
    answers,
    held,
    holdsOf: (fileId: string) => [...(holds.get(fileId) ?? [])],
    ownDeletions: {
      "its own deletion": remove,
      "its deletion of an unfinished upload after 24 hours": remove,
      "its deletion when a ministry closes": () => {
        for (const fileId of stored) {
          remove(fileId);
        }
      },
    },
  };
}
