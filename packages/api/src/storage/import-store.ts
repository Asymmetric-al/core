import "server-only";

import { z } from "zod";

import { getAdminClient } from "@asym/database/supabase/admin";

import {
  IMPORT_BUCKET,
  IMPORT_MAX_CHUNK_BYTES,
} from "../admin/crm/imports/contract";
import type { ImportStore, Upload } from "../admin/crm/imports/contract";
import {
  IMPORT_READ_TIMEOUT_MS,
  IMPORT_REMOVE_TIMEOUT_MS,
} from "../admin/crm/imports/run";

function bucket() {
  const { client } = getAdminClient();

  if (!client) {
    throw new Error("import_storage_unavailable");
  }

  return client.storage.from(IMPORT_BUCKET);
}

function objectKey(batch: string, key: string | null) {
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

  if (
    !key ||
    !uuid.test(batch) ||
    !uuid.test(key.split("/")[0] ?? "") ||
    key !== `${key.split("/")[0]}/${batch}/input.ndjson`
  ) {
    throw new Error("invalid_import_key");
  }

  return key;
}

export async function signImportUpload(upload: Upload) {
  const key = objectKey(upload.batch_id, upload.object_key);

  const { data, error } = await bucket().createSignedUploadUrl(key, {
    upsert: false,
  });

  if (error || !data?.signedUrl) {
    throw new Error("import_sign_failed");
  }

  return { signedUrl: data.signedUrl };
}

async function exactBytes(response: Response, length: number) {
  const reader = response.body?.getReader();

  if (!reader) {
    throw new Error("invalid_import_body");
  }

  const bytes = new Uint8Array(length);
  let offset = 0;

  try {
    while (true) {
      const part = await reader.read();

      if (part.done) {
        break;
      }

      if (part.value.length > length - offset) {
        throw new Error("invalid_import_length");
      }

      bytes.set(part.value, offset);
      offset += part.value.length;
    }

    if (offset !== length) {
      throw new Error("invalid_import_length");
    }

    return bytes;
  } finally {
    await reader.cancel();
  }
}

type SigningBucket = Pick<ReturnType<typeof bucket>, "createSignedUrl">;

const storageTransport = z.object({ fetch: z.function() });

function hasStorageTransport<Files extends object>(
  files: Files,
): files is Files & { fetch: typeof fetch } {
  return storageTransport.safeParse(files).success;
}

const missingMessage = z
  .string()
  .regex(/^(?:object not found|no such (?:key|object))\.?$/i);

const missingObject = z.union([
  z.object({ code: z.literal("NoSuchKey") }),
  z.object({ statusCode: z.literal("404"), message: missingMessage }),
  z.object({ status: z.literal(404), message: missingMessage }),
]);

const absentStatus = z.union([
  z.object({ status: z.union([z.literal(400), z.literal(404)]) }),
  z.object({ statusCode: z.union([z.literal(400), z.literal(404)]) }),
  z.object({
    originalError: z.object({
      status: z.union([z.literal(400), z.literal(404)]),
    }),
  }),
]);

function confirmedAbsent(check: { data: boolean | null; error: unknown }) {
  return (
    check.data === false &&
    (check.error === null ||
      check.error === undefined ||
      absentStatus.safeParse(check.error).success)
  );
}

async function fetchRange(key: string, start: number, maxBytes: number) {
  const signal = AbortSignal.timeout(IMPORT_READ_TIMEOUT_MS);
  const files: SigningBucket = bucket();

  if (!hasStorageTransport(files)) {
    return null;
  }

  const authenticatedFetch = files.fetch;

  files.fetch = (input, init) =>
    authenticatedFetch(input, { ...init, signal, redirect: "error" });

  const { data, error } = await files.createSignedUrl(key, 60);

  if (!signal.aborted && missingObject.safeParse(error).success) {
    return "upload_missing" as const;
  }

  if (error || !data?.signedUrl || signal.aborted) {
    return null;
  }

  return await fetch(data.signedUrl, {
    headers: {
      Range: `bytes=${start}-${start + maxBytes - 1}`,
      "Accept-Encoding": "identity",
    },
    redirect: "error",
    cache: "no-store",
    signal,
  });
}

export const importStore: ImportStore = {
  sign: signImportUpload,
  async read(claim, maxBytes) {
    const key = objectKey(claim.batch_id, claim.object_key);
    const start = claim.byte_offset;

    if (
      claim.phase !== "validate" ||
      !Number.isSafeInteger(start) ||
      start < 0 ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1 ||
      maxBytes > IMPORT_MAX_CHUNK_BYTES ||
      !Number.isSafeInteger(start + maxBytes)
    ) {
      throw new Error("invalid_import_range");
    }

    const response = await fetchRange(key, start, maxBytes).catch(() => null);

    if (response === null) {
      throw new Error("import_read_failed");
    }

    if (response === "upload_missing" || response.status === 404) {
      if (response !== "upload_missing") {
        await response.body?.cancel();
      }

      if (start === 0 && claim.cursor === 0) {
        return { problem: "upload_missing" };
      }

      throw new Error("import_read_failed");
    }

    const range = response.headers.get("content-range");

    if (start === 0 && response.status === 416 && range === "bytes */0") {
      await response.body?.cancel();

      return { bytes: new Uint8Array(), eof: true };
    }

    const parts = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range ?? "");
    const total = Number(parts?.[3]);
    const end = Number(parts?.[2]);

    if (
      response.status !== 206 ||
      !Number.isSafeInteger(total) ||
      Number(parts?.[1]) !== start ||
      end < start ||
      end !== Math.min(total, start + maxBytes) - 1 ||
      (response.headers.get("content-encoding") ?? "identity") !== "identity"
    ) {
      await response.body?.cancel();
      throw new Error("invalid_import_range");
    }

    return {
      bytes: await exactBytes(response, end - start + 1),
      eof: end + 1 === total,
    };
  },
  async remove(claim) {
    const key = objectKey(claim.batch_id, claim.object_key);

    if (claim.phase !== "purge") {
      throw new Error("invalid_import_purge");
    }

    const files = bucket();
    const limit = new AbortController();

    const expired = new Promise<null>((resolve) => {
      limit.signal.addEventListener("abort", () => {
        resolve(null);
      });
    });

    const timer = setTimeout(() => {
      limit.abort();
    }, IMPORT_REMOVE_TIMEOUT_MS);

    if (hasStorageTransport(files)) {
      const authenticatedFetch = files.fetch;

      files.fetch = (input, init) =>
        authenticatedFetch(input, { ...init, signal: limit.signal });
    }

    try {
      const removal = await Promise.race([files.remove([key]), expired]).catch(
        () => null,
      );

      if (!removal || removal.error) {
        throw new Error("import_remove_failed");
      }

      const check = await Promise.race([files.exists(key), expired]).catch(
        () => null,
      );

      if (!check || !confirmedAbsent(check)) {
        throw new Error("import_remove_unverified");
      }
    } finally {
      clearTimeout(timer);
    }
  },
};
