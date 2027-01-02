import { createHash } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as adminDownload } from "../../../../apps/admin/app/api/offboarding-exports/[exportId]/download/route";
import {
  createOffboardingDownloadRoute,
  GET,
} from "../../../../packages/api/src/operator/offboarding-export/download";
import { MemoryExportStorage } from "../../acceptance/issue-2683/memory-export-storage";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const EXPORT_ID = "00000000-0000-4000-8000-0000000000e1";
const USER = "00000000-0000-4000-8000-0000000000f1";
const PART_SIZES = [1000, 1000, 1000, 500];
const TOTAL = 3500;
const CHUNK = 100;

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const ARCHIVE = Buffer.from(
  Array.from({ length: TOTAL }, (_byte, n) => (n * 31 + (n >> 8)) % 256),
);

const DIGEST = sha256(ARCHIVE);
const ETAG = `"${DIGEST}"`;

const PARTS = PART_SIZES.map((bytes, n) => {
  const from = PART_SIZES.slice(0, n).reduce((sum, size) => sum + size, 0);

  return {
    index: n + 1,
    key: `${TENANT}/${EXPORT_ID}/archive.part-0000${n + 1}.bin`,
    bytes,
    sha256: sha256(ARCHIVE.subarray(from, from + bytes)),
    content: ARCHIVE.subarray(from, from + bytes),
  };
});

const partKey = (index: number) => PARTS[index - 1]?.key ?? "";

class ChunkedStorage extends MemoryExportStorage {
  override async readArchivePart(key: string) {
    const body = await super.readArchivePart(key);

    return (
      body?.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(bytes, controller) {
            for (let at = 0; at < bytes.byteLength; at += CHUNK) {
              controller.enqueue(bytes.subarray(at, at + CHUNK));
            }
          },
        }),
      ) ?? null
    );
  }
}

function storedArchive() {
  const storage = new ChunkedStorage();

  for (const { key, content } of PARTS) {
    storage.put({ bucket: "tenant-exports", key, bytes: content });
  }

  return storage;
}

function damage(storage: MemoryExportStorage, index: number, at: number) {
  const name = `tenant-exports/${partKey(index)}`;
  const bytes = Buffer.from(storage.objects.get(name) ?? []);
  bytes.writeUInt8(bytes.readUInt8(at) ^ 255, at);
  storage.objects.set(name, bytes);
}

const partsRead = (storage: MemoryExportStorage) =>
  storage.reads.map((name) => Number(/part-(\d+)\.bin$/.exec(name)?.[1]));

const recordedExport = () =>
  Response.json({
    export_id: EXPORT_ID,
    tenant_id: TENANT,
    archive_parts: PARTS.map(({ content: _content, ...part }) => part),
    archive_sha256: DIGEST,
    archive_size_bytes: TOTAL,
  });

const refusedWith = (hint: string) => () =>
  Response.json(
    { code: "42501", hint, message: "Sign in again.", details: null },
    { status: 403 },
  );

let databaseAnswer: () => Response = recordedExport;
let loginAnswer: () => Response = () => Response.json({ id: USER });

const download = async (
  storage: MemoryExportStorage,
  headers: Record<string, string> = {},
  method = "GET",
) =>
  await createOffboardingDownloadRoute(async () => storage)(
    new NextRequest(
      `https://admin.asymmetric.al/api/offboarding-exports/${EXPORT_ID}/download`,
      {
        method,
        headers: {
          host: "admin.asymmetric.al",
          authorization: "Bearer a-session",
          ...headers,
        },
      },
    ),
    { params: Promise.resolve({ exportId: EXPORT_ID }) },
  );

const bytesOf = async (response: Response) =>
  Buffer.from(await response.arrayBuffer());

const SAFE_HEADERS = {
  "accept-ranges": "bytes",
  etag: ETAG,
  "cache-control": "no-store, no-transform",
  "x-content-type-options": "nosniff",
  "content-disposition": `attachment; filename="organization-export-${EXPORT_ID}.tar"`,
};

function expectWhole(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-range")).toBeNull();
  expect(Object.fromEntries(response.headers)).toMatchObject({
    ...SAFE_HEADERS,
    "content-type": "application/x-tar",
    "content-length": String(TOTAL),
  });
}

function expectPartial(response: Response, start: number, end: number) {
  expect(response.status).toBe(206);
  expect(Object.fromEntries(response.headers)).toMatchObject({
    ...SAFE_HEADERS,
    "content-type": "application/x-tar",
    "content-length": String(end - start + 1),
    "content-range": `bytes ${start}-${end}/${TOTAL}`,
  });
}

beforeEach(() => {
  databaseAnswer = recordedExport;
  loginAnswer = () => Response.json({ id: USER });
  stubSupabasePublicEnv("https://example.supabase.co", "anon-key");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
    new URL(new Request(input, init).url).pathname === "/auth/v1/user"
      ? loginAnswer()
      : databaseAnswer(),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("AL-2683: resuming the download of an organization export", () => {
  it("serves the admin address with the same handler", () => {
    expect(adminDownload).toBe(GET);
  });

  it("offers ranges and the archive's digest on a full download", async () => {
    const response = await download(storedArchive());

    expectWhole(response);
    expect((await bytesOf(response)).equals(ARCHIVE)).toBe(true);
  });

  it("carries on from inside part 2, and reads no earlier part again", async () => {
    const storage = storedArchive();
    const first = await download(storage);
    const reader = first.body?.getReader();
    const kept: Uint8Array[] = [];
    let offset = 0;

    while (offset < 1250) {
      const next = await reader?.read();

      if (!next?.value) {
        throw new Error("The download ended before it was interrupted");
      }

      kept.push(next.value);
      offset += next.value.byteLength;
    }

    await reader?.cancel("the connection broke");
    expect(offset).toBeLessThan(2000);
    storage.reads.length = 0;

    const resumed = await download(storage, {
      range: `bytes=${offset}-`,
      "if-range": first.headers.get("etag") ?? "",
    });

    expectPartial(resumed, offset, TOTAL - 1);
    const joined = Buffer.concat([...kept, await bytesOf(resumed)]);

    expect(joined.byteLength).toBe(TOTAL);
    expect(sha256(joined)).toBe(DIGEST);
    expect(partsRead(storage)).toEqual([2, 3, 4]);
  });

  it.each<[string, string, number, number, number[]]>([
    ["inside one part", "bytes=1100-1349", 1100, 1349, [2]],
    ["across a boundary", "bytes=950-1049", 950, 1049, [1, 2]],
    ["across several parts", "bytes=950-3050", 950, 3050, [1, 2, 3, 4]],
    ["one exact part", "bytes=1000-1999", 1000, 1999, [2]],
    ["the last byte of a part", "bytes=999-999", 999, 999, [1]],
    ["the first byte of a part", "bytes=1000-1000", 1000, 1000, [2]],
    ["a suffix", "bytes=-700", 2800, 3499, [3, 4]],
    ["a suffix longer than the archive", "bytes=-9999", 0, 3499, [1, 2, 3, 4]],
    ["an open end", "bytes=2500-", 2500, 3499, [3, 4]],
    ["an end past the archive", "bytes=3100-999999999", 3100, 3499, [4]],
    ["the first byte", "bytes=0-0", 0, 0, [1]],
    ["the last byte", "bytes=3499-3499", 3499, 3499, [4]],
    ["every byte", "bytes=0-", 0, 3499, [1, 2, 3, 4]],
    ["a unit in capitals", "BYTES=5-9", 5, 9, [1]],
  ])(
    "sends %s (%s) from the parts that hold it",
    async (_case, range, start, end, parts) => {
      const storage = storedArchive();
      const response = await download(storage, { range });

      expectPartial(response, start, end);
      expect(
        (await bytesOf(response)).equals(ARCHIVE.subarray(start, end + 1)),
      ).toBe(true);
      expect(partsRead(storage)).toEqual(parts);
    },
  );

  it("honors a range when If-Range is the archive's strong ETag", async () => {
    const response = await download(storedArchive(), {
      range: "bytes=10-19",
      "if-range": ETAG,
    });

    expectPartial(response, 10, 19);
    expect((await bytesOf(response)).equals(ARCHIVE.subarray(10, 20))).toBe(
      true,
    );
  });

  it.each([
    ["another ETag", `"${"0".repeat(64)}"`],
    ["a weak ETag", `W/${ETAG}`],
    ["an ETag without quotes", DIGEST],
    ["a date", "Sat, 02 Jan 2027 03:04:05 GMT"],
  ])(
    "sends the whole archive when If-Range is %s",
    async (_case, validator) => {
      for (const range of ["bytes=10-19", "bytes=9999-"]) {
        const response = await download(storedArchive(), {
          range,
          "if-range": validator,
        });

        expectWhole(response);
        expect((await bytesOf(response)).equals(ARCHIVE)).toBe(true);
      }
    },
  );

  it("ignores If-Range without a range", async () => {
    const response = await download(storedArchive(), { "if-range": ETAG });

    expectWhole(response);
    expect((await bytesOf(response)).equals(ARCHIVE)).toBe(true);
  });

  it.each([
    "bytes=3500-",
    "bytes=3500-3600",
    "bytes=99999999999999999999999-",
    "bytes=20-10",
    "bytes=-0",
  ])("answers 416 to %s, and reads nothing from Storage", async (range) => {
    const storage = storedArchive();
    const response = await download(storage, { range, "if-range": ETAG });

    expect(response.status).toBe(416);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      ...SAFE_HEADERS,
      "content-range": `bytes */${TOTAL}`,
    });
    expect((await bytesOf(response)).byteLength).toBe(0);
    expect(storage.reads).toEqual([]);
  });

  it.each([
    "bytes=0-9, 20-29",
    "items=0-9",
    "bytes=-",
    "bytes=",
    "bytes=a-b",
    "bytes=1.5-9",
    "bytes=--5",
    "bytes 0-9",
    "0-9",
  ])("ignores the range %j and sends the whole archive", async (range) => {
    const response = await download(storedArchive(), { range });

    expectWhole(response);
    expect((await bytesOf(response)).equals(ARCHIVE)).toBe(true);
  });

  it.each([
    ["before the range", 1, 10],
    ["inside the range", 2, 50],
    ["after the range's last byte", 2, 999],
  ])(
    "breaks off, short of the promised length, when a part it reads is damaged %s",
    async (_case, part, at) => {
      const storage = storedArchive();
      damage(storage, part, at);

      const response = await download(storage, { range: "bytes=950-1149" });
      let received = 0;

      await expect(async () => {
        for await (const chunk of response.body ?? []) {
          received += chunk.byteLength;
        }
      }).rejects.toThrow("differs from its record");
      expect(received).toBeLessThan(200);
    },
  );

  it("is not stopped by damage in a part outside the range", async () => {
    const storage = storedArchive();
    damage(storage, 1, 10);
    damage(storage, 4, 10);
    const response = await download(storage, { range: "bytes=1500-2500" });

    expect((await bytesOf(response)).equals(ARCHIVE.subarray(1500, 2501))).toBe(
      true,
    );
  });

  it("refuses a range when the recorded parts do not add up to the archive", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    const storage = storedArchive();
    databaseAnswer = () =>
      Response.json({
        export_id: EXPORT_ID,
        tenant_id: TENANT,
        archive_parts: PARTS.slice(1),
        archive_sha256: DIGEST,
        archive_size_bytes: TOTAL,
      });

    const response = await download(storage, { range: "bytes=10-19" });

    expect(response.status).toBe(503);
    expect(storage.reads).toEqual([]);
  });

  it.each([2, 3])(
    "stops reading part %i at once when the recipient cancels a stalled range",
    async (stalledPart) => {
      const storage = storedArchive();
      const pulled = vi.fn();
      const cancelled = vi.fn();

      const stalled = new ReadableStream<Uint8Array>(
        {
          async pull() {
            pulled();
            await new Promise(() => {});
          },
          cancel: cancelled,
        },
        { highWaterMark: 0 },
      );

      vi.spyOn(storage, "readArchivePart").mockImplementation(async (key) =>
        key === partKey(stalledPart)
          ? stalled
          : await storage.read("tenant-exports", key),
      );

      const response = await download(storage, { range: "bytes=1500-" });
      expectPartial(response, 1500, TOTAL - 1);
      const reader = response.body?.getReader();

      const received = (async () => {
        let next = await reader?.read();

        while (next && !next.done) {
          next = await reader?.read();
        }
      })();

      await vi.waitFor(() => expect(pulled).toHaveBeenCalledOnce());
      expect(cancelled).not.toHaveBeenCalled();

      await reader?.cancel("the recipient left");
      await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(stalled.locked).toBe(false));
      await received;
    },
  );

  it.each(["bytes=1500-", "bytes=9999-"])(
    "checks the recipient again for the range %s",
    async (range) => {
      const storage = storedArchive();
      const asked = { range, "if-range": ETAG };

      const answer = async (headers: Record<string, string> = asked) => {
        const response = await download(storage, headers);

        return [
          response.status,
          response.headers.get("etag"),
          response.headers.get("cache-control"),
        ];
      };

      await expect(answer({ ...asked, authorization: "" })).resolves.toEqual([
        401,
        null,
        "no-store",
      ]);

      databaseAnswer = refusedWith("FRESH_PROOF_REQUIRED");
      await expect(answer()).resolves.toEqual([403, null, "no-store"]);

      databaseAnswer = refusedWith("SESSION_EXPIRED");
      await expect(answer()).resolves.toEqual([401, null, "no-store"]);

      databaseAnswer = () => Response.json(null);
      await expect(answer()).resolves.toEqual([404, null, "no-store"]);

      loginAnswer = () =>
        Response.json({ message: "invalid JWT" }, { status: 401 });
      await expect(answer()).resolves.toEqual([401, null, "no-store"]);
      expect(storage.reads).toEqual([]);
    },
  );

  it("ignores Range on HEAD requests", async () => {
    const storage = storedArchive();
    const response = await download(storage, { range: "bytes=0-10" }, "HEAD");

    expectWhole(response);
    expect(response.headers.get("cache-control")).toBe(
      "no-store, no-transform",
    );
    await response.body?.cancel();
  });

  it("refuses full downloads with 503 before reading storage when recorded part sizes disagree", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    const storage = storedArchive();
    databaseAnswer = () =>
      Response.json({
        export_id: EXPORT_ID,
        tenant_id: TENANT,
        archive_parts: PARTS.slice(1),
        archive_sha256: DIGEST,
        archive_size_bytes: TOTAL,
      });

    const response = await download(storage);

    expect(response.status).toBe(503);
    expect(storage.reads).toEqual([]);
  });
});
