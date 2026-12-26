import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  deleteStoredFile,
  LIVE_RETENTION_PORTS,
} from "../../../../packages/api/src/admin/imports-migration/retention-ports";
import type {
  HostingRecord,
  RetentionStorage,
  StoredFile,
} from "../../../../packages/api/src/admin/imports-migration/retention-ports";

const file: StoredFile = { tenantId: randomUUID(), fileId: randomUUID() };

function storageDouble() {
  const stored = new Set([file.fileId]);
  const answers = { deletes: true, refuses: false, unreachable: false };

  const storage = {
    delete: vi.fn(async ({ fileId }: StoredFile) => {
      await Promise.resolve();

      if (answers.refuses) {
        throw new Error("storage_refused");
      }

      if (answers.deletes) {
        stored.delete(fileId);
      }
    }),
    isGone: vi.fn(async ({ fileId }: StoredFile) => {
      await Promise.resolve();

      if (answers.unreachable) {
        throw new Error("storage_unreachable");
      }

      return !stored.has(fileId);
    }),
  } satisfies RetentionStorage;

  return { storage, stored, answers };
}

describe("#2555 a stored file", () => {
  it("counts as gone only after storage says that it is", async () => {
    const { storage, stored } = storageDouble();

    await expect(deleteStoredFile(storage, file)).resolves.toBe("gone");
    expect(stored.size).toBe(0);
    expect(storage.isGone).toHaveBeenCalledExactlyOnceWith(file);
  });

  it.each([
    ["storage still has it", { deletes: false }],
    ["storage refuses the deletion", { refuses: true }],
    ["storage can't be asked afterwards", { unreachable: true }],
  ])("is not confirmed when %s, and is tried again", async (_name, answer) => {
    const { storage, answers } = storageDouble();
    const working = { ...answers };
    Object.assign(answers, answer);

    await expect(deleteStoredFile(storage, file)).resolves.toBe(
      "not_confirmed",
    );

    Object.assign(answers, working);
    await expect(deleteStoredFile(storage, file)).resolves.toBe("gone");
  });

  it("is never confirmed while no storage service is delivered", async () => {
    expect(LIVE_RETENTION_PORTS).toEqual({
      storage: undefined,
      hosting: undefined,
    });
    await expect(
      deleteStoredFile(LIVE_RETENTION_PORTS.storage, file),
    ).resolves.toBe("not_confirmed");
  });
});

describe("#2555 the backup window", () => {
  it("is what the hosting record says, or unknown", async () => {
    const recorded = { days: 7 as number | undefined };

    const hosting: HostingRecord = {
      region: async () => await Promise.resolve("eu-central-1"),
      backupWindowDays: async () => await Promise.resolve(recorded.days),
    };

    await expect(hosting.backupWindowDays()).resolves.toBe(7);
    recorded.days = undefined;
    await expect(hosting.backupWindowDays()).resolves.toBeUndefined();
  });
});
