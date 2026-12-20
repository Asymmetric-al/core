import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  RECEIPT_FILE_BUCKET,
  openReceiptFileStream,
  readReceiptFile,
  receiptFileSha256,
  storeReceiptFileIfAbsent,
} from "../../../../../packages/api/src/storage/receipt-file-store";

const KEY =
  "11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.pdf";

const BYTES = new TextEncoder().encode("%PDF-1.7 stored");

const transports: ReturnType<typeof vi.fn<typeof fetch>>[] = [];

interface StorageRefusal {
  message: string;
  status?: number;
  statusCode?: string;
}

function client(answer: {
  upload?: { data: null; error: StorageRefusal };
  download?: { data: Blob | null; error: StorageRefusal | null };
  stream?: {
    data: ReadableStream<Uint8Array | string> | null;
    error: StorageRefusal | null;
  };
}) {
  const buckets: string[] = [];

  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const call = new Request(input, init);
    const url = new URL(call.url);
    const path = `/storage/v1/object/gift-files/${KEY}`;

    if (
      url.origin !== FAKE_SUPABASE_URL ||
      url.pathname !== path ||
      url.search
    ) {
      throw new Error(`Unexpected storage request ${url}`);
    }

    if (call.method === "POST" && !answer.download && !answer.stream) {
      if (answer.upload) {
        const { error } = answer.upload;

        return Response.json(error, {
          status:
            error.status ??
            (error.statusCode === undefined ? 400 : Number(error.statusCode)),
        });
      }

      return Response.json({ Key: KEY });
    }

    const read = answer.download ?? answer.stream;

    if (call.method === "GET" && read) {
      if (read.error) {
        return Response.json(read.error, {
          status: read.error.status ?? Number(read.error.statusCode),
        });
      }

      return new Response(read.data);
    }

    throw new Error(`Unexpected storage operation ${call.method}`);
  });

  transports.push(transport);
  const { storage } = createFakeSupabaseClient(transport);
  const files = storage.from(RECEIPT_FILE_BUCKET);
  const upload = vi.spyOn(files, "upload");
  const download = vi.spyOn(files, "download");
  vi.spyOn(storage, "from").mockImplementation((bucket) => {
    buckets.push(bucket);

    if (bucket !== RECEIPT_FILE_BUCKET) {
      throw new Error(`Unexpected receipt bucket ${bucket}`);
    }

    return files;
  });

  return { buckets, upload, download, client: { storage } };
}

afterEach(() => {
  for (const transport of transports.splice(0)) {
    for (const result of transport.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw new Error("Unexpected offline request", { cause: result.value });
      }
    }
  }
});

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
