import { Client } from "pg";
import { describe, expect, it, test } from "vitest";

import { STORED_FILE_KINDS } from "../../../../scripts/ops/stored-file-copy/kinds.mts";
import { connectSnapshotSource } from "../../../../scripts/ops/stored-file-copy/snapshot.mts";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2683: the second copy's list against the migrated database",
  () => {
    it("names every bucket the migrations make, and no other", async () => {
      const db = new Client({ connectionString: ADMIN_URL });
      await db.connect();

      try {
        const { rows } = await db.query<{ id: string }>(
          "SELECT id FROM storage.buckets",
        );

        expect(rows.map(({ id }) => id).toSorted()).toEqual(
          STORED_FILE_KINDS.map((kind) => kind.bucket).toSorted(),
        );
      } finally {
        await db.end();
      }
    });

    it("reads the rows of every copied kind, and only one copy holds the lock", async () => {
      const first = await connectSnapshotSource(ADMIN_URL);
      const second = await connectSnapshotSource(ADMIN_URL);

      try {
        const snapshot = await first.snapshot();
        expect([...snapshot.rows.keys()].toSorted()).toEqual([
          "cms-media",
          "gift-files",
          "private-files",
        ]);
        await expect(first.lock()).resolves.toBe(true);
        await expect(first.stillLocked()).resolves.toBe(true);
        await expect(second.lock()).resolves.toBe(false);
        await expect(second.stillLocked()).resolves.toBe(false);
      } finally {
        await first.close();
        await second.close();
      }
    });
  },
);
