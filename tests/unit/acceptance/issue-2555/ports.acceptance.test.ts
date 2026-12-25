import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  deleteStoredFile,
  LIVE_RETENTION_PORTS,
  settleStoredHold,
} from "../../../../packages/api/src/admin/imports-migration/retention-ports";
import type {
  HostingRecord,
  StoredFile,
} from "../../../../packages/api/src/admin/imports-migration/retention-ports";
import { storageDouble } from "./storage-double";

const file: StoredFile = { tenantId: randomUUID(), fileId: randomUUID() };

const double = () => storageDouble(file);

describe("#2555 a stored file", () => {
  it("counts as gone only after storage says that it is", async () => {
    const { storage, stored } = double();

    await expect(deleteStoredFile(storage, file)).resolves.toBe("gone");
    expect(stored.size).toBe(0);
    expect(storage.isGone).toHaveBeenCalledExactlyOnceWith(file);
  });

  it.each([
    ["storage still has it", { deletes: false }],
    ["storage refuses the deletion", { refuses: true }],
    ["storage can't be asked afterwards", { unreachable: true }],
  ])("is not confirmed when %s, and is tried again", async (_name, answer) => {
    const { storage, answers } = double();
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
      storedFiles: undefined,
      hosting: undefined,
    });
    await expect(
      deleteStoredFile(LIVE_RETENTION_PORTS.storedFiles, file),
    ).resolves.toBe("not_confirmed");
  });
});

describe("#2555 the hold on a stored file", () => {
  const holdId = randomUUID();
  const apply = { holdId, wanted: true };
  const remove = { holdId, wanted: false };

  it("counts only after storage says that it is there", async () => {
    const { storage, holdsOf } = double();

    await expect(settleStoredHold(storage, file, apply)).resolves.toBe(
      "confirmed",
    );
    expect(holdsOf(file)).toEqual([holdId]);
    await expect(settleStoredHold(storage, file, remove)).resolves.toBe(
      "confirmed",
    );
    expect(holdsOf(file)).toEqual([]);
  });

  it.each([
    ["storage does not keep it", { appliesHolds: false }],
    ["storage refuses it", { refuses: true }],
    ["storage can't be asked afterwards", { unreachable: true }],
  ])("is not confirmed when %s", async (_name, answer) => {
    const { storage, answers } = double();
    Object.assign(answers, answer);

    await expect(settleStoredHold(storage, file, apply)).resolves.toBe(
      "not_confirmed",
    );
  });

  it("stays until storage says that it is gone", async () => {
    const { storage, answers } = double();
    await settleStoredHold(storage, file, apply);
    answers.removesHolds = false;

    await expect(settleStoredHold(storage, file, remove)).resolves.toBe(
      "not_confirmed",
    );
  });

  it("belongs to one ministry, even if another one has a file with the same ID", async () => {
    const { storage, held } = double();
    const other = { ...file, tenantId: randomUUID() };
    await settleStoredHold(storage, file, apply);

    expect(held(file)).toBe(true);
    expect(held(other)).toBe(false);
  });

  it("is never applied again under a reference that was removed", async () => {
    const { storage, held } = double();
    await settleStoredHold(storage, file, apply);
    await settleStoredHold(storage, file, remove);

    await expect(settleStoredHold(storage, file, apply)).resolves.toBe(
      "not_confirmed",
    );
    expect(held(file)).toBe(false);
  });

  it("stops every deletion on the side of storage while one reference is left", async () => {
    const { storage, stored, ownDeletions } = double();
    const second = randomUUID();
    await settleStoredHold(storage, file, apply);
    await settleStoredHold(storage, file, { holdId: second, wanted: true });
    await settleStoredHold(storage, file, remove);

    for (const [name, deletion] of Object.entries(ownDeletions)) {
      expect(() => {
        deletion(file);
      }, name).toThrow("storage_file_is_held");
    }

    await expect(deleteStoredFile(storage, file)).resolves.toBe(
      "not_confirmed",
    );
    expect(stored.size).toBe(1);

    await settleStoredHold(storage, file, { holdId: second, wanted: false });
    await expect(deleteStoredFile(storage, file)).resolves.toBe("gone");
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
