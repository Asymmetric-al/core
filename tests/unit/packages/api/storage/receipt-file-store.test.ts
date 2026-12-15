import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  RECEIPT_FILE_BUCKET,
  openReceiptFileStream,
  readReceiptFile,
  receiptFileSha256,
  storeReceiptFileIfAbsent,
} from "../../../../../packages/api/src/storage/receipt-file-store";
import type { ReceiptFileStoreClient } from "../../../../../packages/api/src/storage/receipt-file-store";

const KEY =
  "11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.pdf";

const BYTES = new TextEncoder().encode("%PDF-1.7 stored");

function client(answer: {
  upload?: { data: unknown; error: unknown };
  download?: { data: unknown; error: unknown };
  stream?: { data: unknown; error: unknown };
}) {
  const buckets: string[] = [];
  const upload = vi.fn(async () => answer.upload ?? { data: {}, error: null });

  const download = vi.fn(() =>
    Object.assign(
      Promise.resolve(answer.download ?? { data: null, error: null }),
      {
        asStream: () =>
          Promise.resolve(answer.stream ?? { data: null, error: null }),
      },
    ),
  );

  return {
    buckets,
    upload,
    download,
    client: {
      storage: {
        from: (bucket: string) => {
          buckets.push(bucket);

          return { upload, download };
        },
      },
    } as unknown as ReceiptFileStoreClient,
  };
}

describe("AL-2681 WP8b P4a: the receipt file store", () => {
  it("stores in the private gift-files bucket as a PDF and never overwrites", async () => {
    const c = client({});
    await storeReceiptFileIfAbsent(c.client, KEY, BYTES);
    expect(RECEIPT_FILE_BUCKET).toBe("gift-files");
    expect(c.buckets).toEqual(["gift-files"]);
    expect(c.upload).toHaveBeenCalledWith(KEY, BYTES, {
      contentType: "application/pdf",
      upsert: false,
    });
  });

  it("attaches a publication digest only to the upload that supplied it", async () => {
    const old = client({});
    await storeReceiptFileIfAbsent(old.client, KEY, BYTES);
    const current = client({});
    const projection = createHash("sha256").update("[]").digest("hex");
    await storeReceiptFileIfAbsent(current.client, KEY, BYTES, projection);
    expect(old.upload).toHaveBeenCalledWith(KEY, BYTES, {
      contentType: "application/pdf",
      upsert: false,
    });
    expect(current.upload).toHaveBeenCalledWith(KEY, BYTES, {
      contentType: "application/pdf",
      upsert: false,
      metadata: { receiptProjection: projection },
    });
  });

  it("treats an object already at the key as stored, and any other refusal as an error", async () => {
    for (const error of [
      { statusCode: "409", message: "Duplicate" },
      { status: 409, message: "x" },
      { message: "The resource already exists" },
    ]) {
      await expect(
        storeReceiptFileIfAbsent(
          client({ upload: { data: null, error } }).client,
          KEY,
          BYTES,
        ),
      ).resolves.toBeUndefined();
    }

    await expect(
      storeReceiptFileIfAbsent(
        client({
          upload: {
            data: null,
            error: { statusCode: "413", message: "too big" },
          },
        }).client,
        KEY,
        BYTES,
      ),
    ).rejects.toThrow("Failed to store the receipt file.");
  });

  it("reads the stored bytes back, null when no object is stored, and throws on any other failure", async () => {
    await expect(
      readReceiptFile(
        client({ download: { data: new Blob([BYTES]), error: null } }).client,
        KEY,
      ),
    ).resolves.toEqual(BYTES);
    await expect(
      readReceiptFile(
        client({
          download: {
            data: null,
            error: { statusCode: "404", message: "Object not found" },
          },
        }).client,
        KEY,
      ),
    ).resolves.toBeNull();
    await expect(
      readReceiptFile(
        client({
          download: {
            data: null,
            error: { statusCode: "500", message: "down" },
          },
        }).client,
        KEY,
      ),
    ).rejects.toThrow("Failed to read the receipt file.");
  });

  it("opens a stream of the stored object, or null when none is stored", async () => {
    const stream = new Blob([BYTES]).stream();
    await expect(
      openReceiptFileStream(
        client({ stream: { data: stream, error: null } }).client,
        KEY,
      ),
    ).resolves.toBe(stream);
    await expect(
      openReceiptFileStream(
        client({
          stream: { data: null, error: { status: 404, message: "missing" } },
        }).client,
        KEY,
      ),
    ).resolves.toBeNull();
  });

  it("hashes bytes as lower-case hex SHA-256", () => {
    expect(receiptFileSha256(BYTES)).toBe(
      createHash("sha256").update(BYTES).digest("hex"),
    );
  });

  it("checks each chunk of an ordinary stream and cancels on non-byte data", async () => {
    const cancel = vi.fn();

    const data = new ReadableStream<Uint8Array | string>({
      start(controller) {
        controller.enqueue(BYTES);
        controller.enqueue("not PDF bytes");
      },
      cancel,
    });

    const stream = await openReceiptFileStream(
      client({ stream: { data, error: null } }).client,
      KEY,
    );

    const reader = stream?.getReader();
    await expect(reader?.read()).resolves.toEqual({
      done: false,
      value: BYTES,
    });
    await expect(reader?.read()).rejects.toThrow("receipt file");
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  });
});
