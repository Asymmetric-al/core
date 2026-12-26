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

const storedUnder = (id: string, version: string): StoredFile => ({
  tenantId: "tenant-1",
  id: "file-1",
  state: "clean",
  type: "csv",
  receivedBytes: bytes.length,
  profile: { id, version },
  readRevision: 1,
  importRevision: 1,
  readFor: "person-1",
  stopped: undefined,
  separator: ",",
  encoding: undefined,
  encodingConfirmed: false,
  rowCount: undefined,
  columnEnds: undefined,
  samples: undefined,
  sheets: undefined,
  sheet: undefined,
  formulaCells: undefined,
  ...sealed,
});

const opened = async (id: string, version: string) => {
  const file = await openCleanFile(
    {
      custody: {
        take: async () => await Promise.resolve({ receivedBytes: 0 }),
        place: async () => await Promise.resolve({ state: "closed" }),
        finish: async () => await Promise.resolve(sealed),
        discard: async () => {
          await Promise.resolve();
        },
        verdict: async () =>
          await Promise.resolve({ state: "clean", ...sealed }),
        read: () => partsOf(bytes),
      },
    },
    storedUnder(id, version),
    [],
  );

  if ("outcome" in file) {
    throw new Error(file.code);
  }

  return file;
};

test("reads a file under the profile it was accepted with", async () => {
  const file = await opened("staff-import", "2");

  await expect(readFacts(file)).resolves.toEqual({
    outcome: "refused",
    code: "file_over_limits",
  });
});

test.each([
  ["nobody registered", "staff-import", "9"],
  ["has no limit for a row", "staff-import", "1"],
  ["belongs to another import", "bank-statement", "1"],
])("reads no file under a profile that %s", async (_, id, version) => {
  await expect(opened(id, version)).rejects.toThrow("upload_out_of_date");
});
