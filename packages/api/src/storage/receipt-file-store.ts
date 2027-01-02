import { createHash } from "node:crypto";

import { z } from "zod";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export const RECEIPT_FILE_BUCKET = "gift-files";
export const RECEIPT_FILE_MAX_BYTES = 2 * 1024 * 1024;

export type ReceiptFileStoreClient = Pick<AdminSupabaseClient, "storage">;

const numericOrStringSchema = z.union([z.string(), z.number()]);

const storageErrorSchema = z.object({
  statusCode: numericOrStringSchema.optional(),
  status: numericOrStringSchema.optional(),
  message: z.string().optional(),
  originalError: z
    .object({
      status: numericOrStringSchema.optional(),
    })
    .nullable()
    .optional(),
});

interface ReceiptUploadOptions {
  contentType: string;
  upsert: boolean;
  metadata?: { receiptProjection: string };
}

function hasByteController(
  stream: ReadableStream<unknown>,
): stream is ReadableStream<Uint8Array> {
  try {
    const reader = stream.getReader({ mode: "byob" });
    reader.releaseLock();

    return true;
  } catch (error) {
    if (error instanceof TypeError) {
      return false;
    }

    throw error;
  }
}

function errorFields(cause: unknown) {
  const parsed = storageErrorSchema.safeParse(cause);

  if (!parsed.success) {
    return null;
  }

  return {
    statusCode:
      parsed.data.statusCode === undefined
        ? ""
        : String(parsed.data.statusCode),
    status: Number(parsed.data.status ?? 0),
    originalStatus: Number(parsed.data.originalError?.status ?? 0),
    message: parsed.data.message ?? "",
  };
}

export function isAlreadyStored(cause: unknown): boolean {
  const e = errorFields(cause);

  return (
    e !== null &&
    (e.statusCode === "409" ||
      e.status === 409 ||
      /already exists|duplicate/i.test(e.message))
  );
}

export function isNotStored(cause: unknown): boolean {
  const e = errorFields(cause);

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
  const uploadOptions: ReceiptUploadOptions = {
    contentType: "application/pdf",
    upsert: false,
  };

  if (projection !== undefined) {
    uploadOptions.metadata = { receiptProjection: projection };
  }

  const { error } = await client.storage
    .from(RECEIPT_FILE_BUCKET)
    .upload(key, bytes, uploadOptions);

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

  if (error) {
    if (isNotStored(error)) {
      return null;
    }

    throw new Error("Failed to read the receipt file.");
  }

  if (!(data instanceof Blob)) {
    return null;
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

  if (error) {
    if (isNotStored(error)) {
      return null;
    }

    throw new Error("Failed to read the receipt file.");
  }

  if (!(data instanceof ReadableStream)) {
    return null;
  }

  const stream: ReadableStream<unknown> = data;

  if (hasByteController(stream)) {
    return stream;
  }

  return stream.pipeThrough(
    new TransformStream<unknown, Uint8Array>({
      transform(chunk, controller) {
        if (!(chunk instanceof Uint8Array)) {
          throw new TypeError("Failed to read the receipt file.");
        }

        controller.enqueue(chunk);
      },
    }),
  );
}

export function receiptFileSha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
