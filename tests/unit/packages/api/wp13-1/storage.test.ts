import { randomUUID } from "node:crypto";
import { afterEach, describe, it, expect, vi } from "vitest";

import {
  changeImport,
  readImport,
} from "../../../../../packages/api/src/admin/crm/imports/service";
import {
  importStore,
  signImportUpload,
} from "../../../../../packages/api/src/storage/import-store";
import type {
  Claim,
  HumanImports,
} from "../../../../../packages/api/src/admin/crm/imports/contract";

const bucket = vi.hoisted(() => ({
  createSignedUploadUrl: vi.fn(),
  createSignedUrl: vi.fn(),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({
    client: {
      storage: {
        from: (name: string) => {
          expect(name).toBe("core-imports");

          return { ...bucket, fetch: vi.fn() };
        },
      },
    },
  }),
}));

const batch_id = randomUUID();
const object_key = `${randomUUID()}/${batch_id}/input.ndjson`;

const claim: Claim = {
  batch_id,
  object_key,
  phase: "validate",
  attempt: 2,
  cursor: 1,
  byte_offset: 10,
};

const session = (): HumanImports => ({
  issue_import_upload: vi.fn(async () => ({ batch_id, object_key })),
  read_import_batch: vi.fn(),
  commit_import: vi.fn(),
  reverse_import: vi.fn(),
  start_import_dry_run: vi.fn(),
  resume_import: vi.fn(),
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("private import files", () => {
  it("signs only the command result with overwrite disabled and returns no object key", async () => {
    const db = session();
    const args = { p_request_id: randomUUID(), p_source: "legacy" };
    const method = "issue_import_upload";
    bucket.createSignedUploadUrl.mockResolvedValue({
      data: { signedUrl: "upload" },
    });
    await expect(
      changeImport(db, signImportUpload, {
        method,
        args: { ...args, object_key },
      }),
    ).rejects.toThrow(/object_key/);
    expect(db.issue_import_upload).not.toHaveBeenCalled();
    await expect(
      changeImport(db, signImportUpload, { method, args }),
    ).resolves.toEqual({ batch_id, signedUrl: "upload" });
    expect(bucket.createSignedUploadUrl).toHaveBeenCalledExactlyOnceWith(
      object_key,
      {
        upsert: false,
      },
    );
    await expect(
      signImportUpload({ batch_id: randomUUID(), object_key }),
    ).rejects.toThrow("invalid_import_key");
    expect(bucket.createSignedUploadUrl).toHaveBeenCalledOnce();
  });

  it("keeps batch reads out of POST and validates the reject cursor", async () => {
    const db = session();
    await expect(
      changeImport(db, signImportUpload, {
        method: "read_import_batch",
        args: { p_batch_id: batch_id, p_after: 0 },
      }),
    ).rejects.toThrow(/method/);
    expect(() =>
      readImport(db, new URLSearchParams({ batch_id, after: "-1" })),
    ).toThrow(/after/);
    await readImport(db, new URLSearchParams({ batch_id, after: "50" }));
    expect(db.read_import_batch).toHaveBeenCalledExactlyOnceWith({
      p_batch_id: batch_id,
      p_after: 50,
    });
  });

  it.each([
    [206, "bytes 10-12/13", "abc", true],
    [206, "bytes 10-13/16", "abcd", false],
    [200, "bytes 10-13/14", "abcd", null],
    [206, "bytes 11-13/14", "abc", null],
    [206, "bytes 10-11/16", "ab", null],
    [206, "bytes 10-13/14", "abc", null],
    [206, "bytes 10-13/14", "abcde", null],
    [206, "bytes 10-13/*", "abcd", null],
  ] as const)(
    "verifies range %i %s and body %s",
    async (status, range, body, eof) => {
      bucket.createSignedUrl.mockResolvedValue({ data: { signedUrl: "read" } });

      const request = vi.fn(
        async () =>
          new Response(body, { status, headers: { "Content-Range": range } }),
      );

      vi.stubGlobal("fetch", request);
      const result = importStore.read(claim, 4);

      if (eof === null) {
        const reason =
          status === 206 && range === "bytes 10-13/14"
            ? "invalid_import_length"
            : "invalid_import_range";

        await expect(result).rejects.toThrow(reason);
      } else {
        await expect(result).resolves.toEqual({
          bytes: new TextEncoder().encode(body),
          eof,
        });
      }

      expect(request).toHaveBeenCalledWith(
        "read",
        expect.objectContaining({
          headers: expect.objectContaining({ Range: "bytes=10-13" }),
          redirect: "error",
          cache: "no-store",
        }),
      );
    },
  );

  it("recognizes a missing upload on the first read and leaves transport errors retryable", async () => {
    const first = { ...claim, cursor: 0, byte_offset: 0 };

    const missing = {
      data: null,
      error: { statusCode: "404", message: "Object not found" },
    };

    bucket.createSignedUrl.mockResolvedValueOnce(missing);
    await expect(importStore.read(first, 10)).resolves.toEqual({
      problem: "upload_missing",
    });
    bucket.createSignedUrl.mockResolvedValueOnce(missing);
    await expect(importStore.read(claim, 10)).rejects.toThrow(
      "import_read_failed",
    );
    bucket.createSignedUrl.mockResolvedValueOnce({
      data: null,
      error: { statusCode: "503", message: "Service unavailable" },
    });
    await expect(importStore.read(first, 10)).rejects.toThrow(
      "import_read_failed",
    );
    bucket.createSignedUrl.mockResolvedValueOnce({
      data: null,
      error: { statusCode: "404", message: "Bucket not found" },
    });
    await expect(importStore.read(first, 10)).rejects.toThrow(
      "import_read_failed",
    );
  });

  it("recognizes an object that disappears between signing and the first download", async () => {
    bucket.createSignedUrl.mockResolvedValue({ data: { signedUrl: "read" } });
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));

    await expect(
      importStore.read({ ...claim, cursor: 0, byte_offset: 0 }, 10),
    ).resolves.toEqual({
      problem: "upload_missing",
    });
    await expect(importStore.read(claim, 10)).rejects.toThrow(
      "import_read_failed",
    );
  });

  it("recognizes empty objects only at the initial offset", async () => {
    bucket.createSignedUrl.mockResolvedValue({ data: { signedUrl: "read" } });
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(null, {
          status: 416,
          headers: { "Content-Range": "bytes */0" },
        }),
    );
    await expect(importStore.read(claim, 10)).rejects.toThrow(
      "invalid_import_range",
    );
    await expect(
      importStore.read({ ...claim, byte_offset: 0 }, 10),
    ).resolves.toEqual({ bytes: new Uint8Array(), eof: true });
  });
});
