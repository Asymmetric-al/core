import { createHash } from "node:crypto";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export const RECEIPT_FILE_BUCKET = "gift-files";
export const RECEIPT_FILE_MAX_BYTES = 2 * 1024 * 1024;

export type ReceiptFileStoreClient = Pick<AdminSupabaseClient, "storage">;

function errorFields(error: unknown) {
  if (!error || typeof error !== "object") {
    return null;
  }

  const e = error as {
    statusCode?: unknown;
    status?: unknown;
    message?: unknown;
    originalError?: { status?: unknown } | null;
  };

  return {
    statusCode: e.statusCode === undefined ? "" : String(e.statusCode),
    status: Number(e.status ?? 0),
    originalStatus: Number(e.originalError?.status ?? 0),
    message: typeof e.message === "string" ? e.message : "",
  };
}

function isAlreadyStored(error: unknown): boolean {
  const e = errorFields(error);

  return (
    e !== null &&
    (e.statusCode === "409" ||
      e.status === 409 ||
      /already exists|duplicate/i.test(e.message))
  );
}

export function isNotStored(error: unknown): boolean {
  const e = errorFields(error);

  return (
    e !== null &&
    (e.statusCode === "404" ||
      e.status === 404 ||
      e.originalStatus === 404 ||
      /not\s*found|no such (key|object)/i.test(e.message))
  );
}

export async function storeReceiptFileIfAbsent(
  client: ReceiptFileStoreClient,
  key: string,
  bytes: Uint8Array,
  projection?: string,
): Promise<void> {
  const { error } = await client.storage
    .from(RECEIPT_FILE_BUCKET)
    .upload(key, bytes, {
      contentType: "application/pdf",
      upsert: false,
      ...(projection === undefined
        ? {}
        : { metadata: { receiptProjection: projection } }),
    });

  if (error && !isAlreadyStored(error)) {
    throw new Error("Failed to store the receipt file.");
  }
}

export async function readReceiptFile(
  client: ReceiptFileStoreClient,
  key: string,
): Promise<Uint8Array | null> {
  const { data, error } = await client.storage
    .from(RECEIPT_FILE_BUCKET)
    .download(key);

  if (error || !data) {
    if (!error || isNotStored(error)) {
      return null;
    }

    throw new Error("Failed to read the receipt file.");
  }

  return new Uint8Array(await data.arrayBuffer());
}

export async function openReceiptFileStream(
  client: ReceiptFileStoreClient,
  key: string,
): Promise<ReadableStream<Uint8Array> | null> {
  const { data, error } = await client.storage
    .from(RECEIPT_FILE_BUCKET)
    .download(key)
    .asStream();

  if (error || !data) {
    if (!error || isNotStored(error)) {
      return null;
    }

    throw new Error("Failed to read the receipt file.");
  }

  return data as ReadableStream<Uint8Array>;
}

export function receiptFileSha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
