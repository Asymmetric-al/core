import { createHash, randomUUID } from "node:crypto";

import { FILE_BUCKET } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import type {
  CustodyVerdict,
  FilePart,
  HeldFile,
  ImportOwners,
  SealedFile,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";

interface OpenPlace {
  readonly id: string;
  readonly part: FilePart;
  stored?: Uint8Array;
}

export interface HeldBytes {
  bytes: Uint8Array;
  open?: OpenPlace | undefined;
  sealed?: SealedFile;
}

const STORE = "http://127.0.0.1:54321";
const PLACES = `/storage/v1/object/upload/sign/${FILE_BUCKET}/`;

export async function* partsOf(bytes: Uint8Array) {
  for (let start = 0; start < bytes.length; start += 65_536) {
    yield await Promise.resolve(bytes.slice(start, start + 65_536));
  }
}

export function memoryCustody(
  store = STORE,
  receiving?: (part: FilePart) => Promise<boolean>,
) {
  const files = new Map<string, HeldBytes>();
  const ended = new Set<string>();
  const signed = new Map<string, string>();
  const calls: string[] = [];
  let state: CustodyVerdict["state"] = "clean";

  const keyOf = ({ tenantId, fileId }: HeldFile) => `${tenantId}/${fileId}`;

  const placeAt = (address: string) => {
    const { pathname, search } = new URL(address);
    const key = signed.get(`${pathname}${search}`);
    const file = key === undefined ? undefined : files.get(key);

    return {
      isSigned: key !== undefined,
      place:
        file?.open !== undefined && pathname.endsWith(`/${file.open.id}`)
          ? file.open
          : undefined,
    };
  };

  const put = async (address: string, bytes: Uint8Array): Promise<number> => {
    const { isSigned, place } = placeAt(address);

    if (!isSigned) {
      return 400;
    }

    if (
      place === undefined ||
      !(await receiving?.(place.part)) ||
      placeAt(address).place !== place
    ) {
      return 403;
    }

    if (place.stored !== undefined) {
      return 409;
    }

    if (bytes.length !== place.part.byteLength) {
      return 403;
    }

    place.stored = Uint8Array.from(bytes);

    return 200;
  };

  const storeUnchecked = (address: string, bytes: Uint8Array) => {
    const { place } = placeAt(address);

    if (place === undefined) {
      throw new Error("No open place has this address");
    }

    place.stored = Uint8Array.from(bytes);
  };

  const custody: ImportOwners["custody"] = {
    take: async (held) => {
      calls.push("take");
      await Promise.resolve();

      const file = files.get(keyOf(held));
      const stored = file?.open?.stored;

      if (file !== undefined && stored !== undefined) {
        if (stored.length === file.open?.part.byteLength) {
          file.bytes = new Uint8Array(Buffer.concat([file.bytes, stored]));
        }

        file.open = undefined;
      }

      return { receivedBytes: file?.bytes.length ?? 0 };
    },

    place: async (part) => {
      calls.push("place");

      if (!(await receiving?.(part))) {
        return { state: "closed" };
      }

      const key = keyOf(part);
      const file = files.get(key) ?? { bytes: new Uint8Array() };

      if (ended.has(key) || file.sealed !== undefined) {
        return { state: "closed" };
      }

      if (file.bytes.length !== part.from || file.open?.stored !== undefined) {
        return { state: "arrived" };
      }

      file.open ??= { id: randomUUID(), part };
      files.set(key, file);

      const path = `${PLACES}${key}/${file.open.id}?token=${randomUUID()}`;
      signed.set(path, key);

      return { state: "open", address: `${store}${path}` };
    },

    finish: async (held) => {
      calls.push("finish");

      const key = keyOf(held);
      const file = files.get(key) ?? { bytes: new Uint8Array() };
      files.set(key, file);
      file.open = undefined;

      file.sealed ??= {
        sizeBytes: file.bytes.length,
        digest: createHash("sha256").update(file.bytes).digest("hex"),
        generation: randomUUID(),
      };

      return await Promise.resolve(file.sealed);
    },

    discard: async (held) => {
      calls.push("discard");
      ended.add(keyOf(held));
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
    put,
    storeUnchecked,
    say: (verdict: CustodyVerdict["state"]) => {
      state = verdict;
    },
  };
}
