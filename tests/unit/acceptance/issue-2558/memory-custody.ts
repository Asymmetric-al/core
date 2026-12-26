import { createHash, randomUUID } from "node:crypto";

import type {
  CustodyVerdict,
  HeldFile,
  ImportOwners,
  SealedFile,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";

export interface HeldBytes {
  bytes: Uint8Array;
  sealed?: SealedFile;
}

export async function* partsOf(bytes: Uint8Array) {
  for (let start = 0; start < bytes.length; start += 65_536) {
    yield await Promise.resolve(bytes.slice(start, start + 65_536));
  }
}

export function memoryCustody() {
  const files = new Map<string, HeldBytes>();
  const calls: string[] = [];
  let state: CustodyVerdict["state"] = "clean";

  const keyOf = ({ tenantId, fileId }: HeldFile) => `${tenantId}/${fileId}`;

  const custody: ImportOwners["custody"] = {
    store: async ({ from, body, ...held }) => {
      calls.push("store");

      const key = keyOf(held);
      const file = files.get(key) ?? { bytes: new Uint8Array() };

      if (file.sealed !== undefined) {
        throw new Error("The bytes of this file never change");
      }

      const parts: Uint8Array[] = [];

      try {
        for await (const part of body) {
          parts.push(part);
        }
      } finally {
        const written = Buffer.concat(parts);

        file.bytes = new Uint8Array(
          Buffer.concat([
            file.bytes.slice(0, from),
            written,
            file.bytes.slice(from + written.length),
          ]),
        );
        files.set(key, file);
      }

      return { receivedBytes: from + Buffer.concat(parts).length };
    },

    finish: async (held) => {
      calls.push("finish");

      const key = keyOf(held);
      const file = files.get(key) ?? { bytes: new Uint8Array() };
      files.set(key, file);

      file.sealed ??= {
        sizeBytes: file.bytes.length,
        digest: createHash("sha256").update(file.bytes).digest("hex"),
        generation: randomUUID(),
      };

      return await Promise.resolve(file.sealed);
    },

    discard: async (held) => {
      calls.push("discard");
      files.delete(keyOf(held));
      await Promise.resolve();
    },

    verdict: async (held) => {
      calls.push("verdict");
      const sealed = files.get(keyOf(held))?.sealed;
      await Promise.resolve();

      if (state !== "clean") {
        return { state };
      }

      return sealed === undefined
        ? { state: "refused" }
        : { state: "clean", ...sealed };
    },

    read: (held) => {
      calls.push("read");

      return partsOf(files.get(keyOf(held))?.bytes ?? new Uint8Array());
    },
  };

  return {
    custody,
    files,
    calls,
    say: (verdict: CustodyVerdict["state"]) => {
      state = verdict;
    },
  };
}
