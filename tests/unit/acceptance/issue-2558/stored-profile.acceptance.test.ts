import { createHash } from "node:crypto";

import { expect, test } from "vitest";

import type { StoredFile } from "../../../../packages/api/src/admin/imports-migration/import-file-records";
import {
  openCleanFile,
  readFacts,
} from "../../../../packages/api/src/admin/imports-migration/import-files";
import { partsOf } from "./memory-custody";

const LONG_ROW = `a,b\n${Array.from({ length: 13 }, () => "y".repeat(90_000)).join(",")}\n`;
const bytes = new TextEncoder().encode(LONG_ROW);

const sealed = {
  sizeBytes: bytes.length,
  digest: createHash("sha256").update(bytes).digest("hex"),
  generation: "1",
};

const storedUnder = (version: string): StoredFile => ({
  tenantId: "tenant-1",
  id: "file-1",
  state: "clean",
  type: "csv",
  receivedBytes: bytes.length,
  profile: { id: "staff-import", version },
  readRevision: 1,
  readFor: "person-1",
  stopped: undefined,
  separator: ",",
  encoding: undefined,
  encodingConfirmed: false,
  rowCount: undefined,
  columnEnds: undefined,
  samples: undefined,
  ...sealed,
});

const opened = async (version: string) => {
  const file = await openCleanFile(
    {
      custody: {
        store: async () => await Promise.resolve({ receivedBytes: 0 }),
        finish: async () => await Promise.resolve(sealed),
        discard: async () => {
          await Promise.resolve();
        },
        verdict: async () =>
          await Promise.resolve({ state: "clean", ...sealed }),
        read: () => partsOf(bytes),
      },
    },
    storedUnder(version),
    [],
  );

  if ("outcome" in file) {
    throw new Error(file.code);
  }

  return file;
};

test("reads a file under the profile version it was accepted with, not under the newest", async () => {
  const first = await opened("1");
  const second = await opened("2");

  expect(first.accepted.target).toMatchObject({
    id: "staff-import",
    version: "1",
  });
  await expect(readFacts(first)).resolves.toMatchObject({ rowCount: 2 });
  await expect(readFacts(second)).resolves.toEqual({
    outcome: "refused",
    code: "file_over_limits",
  });
});

test("reads no file under a profile version nobody registered", async () => {
  await expect(opened("9")).rejects.toThrow(
    "This import profile version is not registered",
  );
});
