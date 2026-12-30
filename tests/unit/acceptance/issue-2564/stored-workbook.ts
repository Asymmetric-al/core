import { createHash } from "node:crypto";

import type { StoredFile } from "../../../../packages/api/src/admin/imports-migration/import-file-records";
import {
  openCleanFile,
  readFacts,
} from "../../../../packages/api/src/admin/imports-migration/import-files";
import type { CustodyVerdict } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { ImportFileAccepted } from "../../../../packages/lib/import/profiles";
import type {
  ImportTextBounds,
  ImportWorkbookBounds,
} from "../../../../packages/lib/import/text";
import { partsOf } from "../issue-2558/memory-custody";

export interface Limits {
  readonly bounds?: Partial<ImportTextBounds>;
  readonly workbook?: Partial<ImportWorkbookBounds>;
}

interface Opening {
  readonly given?: Uint8Array;
  readonly verdict?: CustodyVerdict["state"];
  readonly stored?: Partial<StoredFile>;
  readonly keep?: () => Promise<void>;
  readonly onRead?: (bytes: number) => void;
}

export function withLimits(
  accepted: ImportFileAccepted,
  { bounds, workbook }: Limits,
): ImportFileAccepted {
  const { target } = accepted;

  if (target.workbook === undefined) {
    throw new Error("The profile has no limits for a workbook");
  }

  return {
    ...accepted,
    target: {
      ...target,
      bounds: { ...target.bounds, ...bounds },
      workbook: { ...target.workbook, ...workbook },
    },
  };
}

export const openStored = async (
  bytes: Uint8Array,
  {
    given = bytes,
    verdict = "clean",
    stored,
    keep,
    onRead = () => undefined,
  }: Opening = {},
) => {
  const sealed = {
    sizeBytes: bytes.length,
    digest: createHash("sha256").update(bytes).digest("hex"),
    generation: "1",
  };

  return await openCleanFile(
    {
      custody: {
        take: async () => await Promise.resolve({ receivedBytes: 0 }),
        place: async () => await Promise.resolve({ state: "closed" }),
        finish: async () => await Promise.resolve(sealed),
        verdict: async () =>
          await Promise.resolve(
            verdict === "clean"
              ? { state: verdict, ...sealed }
              : { state: verdict },
          ),
        read: async function* read() {
          for await (const part of partsOf(given)) {
            onRead(part.length);
            yield part;
          }
        },
      },
    },
    {
      tenantId: "tenant-1",
      id: "file-1",
      state: "clean",
      type: "xlsx",
      receivedBytes: bytes.length,
      profile: { id: "staff-import", version: "3" },
      readRevision: 1,
      importRevision: 1,
      readFor: "person-1",
      stopped: undefined,
      separator: undefined,
      encoding: undefined,
      encodingConfirmed: false,
      rowCount: undefined,
      columnEnds: undefined,
      samples: undefined,
      sheets: undefined,
      sheet: undefined,
      formulaCells: undefined,
      ...sealed,
      ...stored,
    },
    [],
    keep,
  );
};

export const readStored = async (
  bytes: Uint8Array,
  { limits = {}, ...opening }: Opening & { readonly limits?: Limits } = {},
) => {
  const file = await openStored(bytes, opening);

  return "outcome" in file
    ? file
    : await readFacts({ ...file, accepted: withLimits(file.accepted, limits) });
};
