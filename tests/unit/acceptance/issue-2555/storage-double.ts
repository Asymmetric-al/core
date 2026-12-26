import { vi } from "vitest";

import type {
  RetentionStorage,
  StoredFile,
} from "../../../../packages/api/src/admin/imports-migration/retention-ports";

const keyOf = ({ tenantId, fileId }: StoredFile) => `${tenantId}/${fileId}`;

export function storageDouble(...files: readonly StoredFile[]) {
  const stored = new Map(files.map((file) => [keyOf(file), file]));
  const holds = new Map<string, Set<string>>();
  const removed = new Set<string>();

  const answers = {
    deletes: true,
    refuses: false,
    unreachable: false,
    appliesHolds: true,
    removesHolds: true,
  };

  const held = (file: StoredFile) => (holds.get(keyOf(file))?.size ?? 0) > 0;

  const remove = (file: StoredFile) => {
    if (held(file)) {
      throw new Error("storage_file_is_held");
    }

    stored.delete(keyOf(file));
  };

  const storage = {
    delete: vi.fn(async (file: StoredFile) => {
      await Promise.resolve();

      if (answers.refuses) {
        throw new Error("storage_refused");
      }

      if (answers.deletes) {
        remove(file);
      }
    }),
    isGone: vi.fn(async (file: StoredFile) => {
      await Promise.resolve();

      if (answers.unreachable) {
        throw new Error("storage_unreachable");
      }

      return !stored.has(keyOf(file));
    }),
    applyHold: vi.fn(async (file: StoredFile, holdId: string) => {
      await Promise.resolve();

      if (answers.refuses) {
        throw new Error("storage_refused");
      }

      if (answers.appliesHolds && !removed.has(holdId)) {
        holds.set(
          keyOf(file),
          new Set([...(holds.get(keyOf(file)) ?? []), holdId]),
        );
      }
    }),
    removeHold: vi.fn(async (file: StoredFile, holdId: string) => {
      await Promise.resolve();

      if (answers.removesHolds) {
        removed.add(holdId);
        holds.get(keyOf(file))?.delete(holdId);
      }
    }),
    isHeld: vi.fn(async (file: StoredFile, holdId: string) => {
      await Promise.resolve();

      if (answers.unreachable) {
        throw new Error("storage_unreachable");
      }

      return holds.get(keyOf(file))?.has(holdId) === true;
    }),
  } satisfies RetentionStorage;

  return {
    storage,
    stored,
    answers,
    held,
    holdsOf: (file: StoredFile) => [...(holds.get(keyOf(file)) ?? [])],
    ownDeletions: {
      "its own deletion": remove,
      "its deletion of an unfinished upload after 24 hours": remove,
      "its deletion when a ministry closes": () => {
        for (const file of stored.values()) {
          remove(file);
        }
      },
    },
  };
}
