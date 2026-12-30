import { randomUUID } from "node:crypto";
import { getAdminClient } from "@asym/database/supabase/admin";
import {
  afterAll,
  afterEach,
  assert,
  beforeEach,
  describe,
  it,
  expect,
  vi,
} from "vitest";

import {
  changeImport,
  readImport,
} from "../../../../../packages/api/src/admin/crm/imports/service";
import { IMPORT_REMOVE_TIMEOUT_MS } from "../../../../../packages/api/src/admin/crm/imports/run";
import {
  importStore,
  signImportUpload,
} from "../../../../../packages/api/src/storage/import-store";
import type {
  Claim,
  HumanImports,
} from "../../../../../packages/api/src/admin/crm/imports/contract";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-imports");
});

function signingBucket() {
  const { client } = getAdminClient();
  assert.isNotNull(client);
  const files = client.storage.from("core-imports");

  return {
    from: vi.spyOn(client.storage, "from").mockReturnValue(files),
    createSignedUploadUrl: vi.spyOn(files, "createSignedUploadUrl"),
    createSignedUrl: vi.spyOn(files, "createSignedUrl"),
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("Unexpected import storage request");
  });
});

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
  read_active_import: vi.fn(),
  issue_import_upload: vi.fn(async () => ({ batch_id, object_key })),
  read_import_batch: vi.fn(),
  commit_import: vi.fn(),
  reverse_import: vi.fn(),
  start_import_dry_run: vi.fn(),
  resume_import: vi.fn(),
  confirm_import_addresses: vi.fn(),
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

afterAll(() => vi.unstubAllEnvs());

describe("private import files", () => {
  it("signs only the command result with overwrite disabled and returns no object key", async () => {
    const db = session();
    const args = { p_request_id: randomUUID(), p_source: "legacy" };
    const method = "issue_import_upload";
    const bucket = signingBucket();
    bucket.createSignedUploadUrl.mockResolvedValue({
      data: { signedUrl: "upload", path: object_key, token: "fixture" },
      error: null,
    });
    await expect(
      changeImport(db, signImportUpload, {
        method,
        args: { ...args, object_key },
      }),
    ).rejects.toThrow(/object_key/);
    expect(db.issue_import_upload).not.toHaveBeenCalled();
    const onStarted = vi.fn<() => void>();
    await expect(
      changeImport(db, signImportUpload, { method, args }, onStarted),
    ).resolves.toEqual({ batch_id, signedUrl: "upload" });
    expect(onStarted).not.toHaveBeenCalled();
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
    expect(bucket.from).toHaveBeenCalledExactlyOnceWith("core-imports");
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

  const headers: unknown = expect.objectContaining({ Range: "bytes=10-13" });

  const rangeOptions: unknown = expect.objectContaining({
    headers,
    redirect: "error",
    cache: "no-store",
  });

  function rangeRequest(status: number, range: string, body: string) {
    const bucket = signingBucket();
    bucket.createSignedUrl.mockResolvedValue({
      data: { signedUrl: "read" },
      error: null,
    });

    const request = vi.fn(
      async () =>
        new Response(body, { status, headers: { "Content-Range": range } }),
    );

    vi.stubGlobal("fetch", request);

    return { bucket, request };
  }

  it.each([
    [206, "bytes 10-12/13", "abc", true],
    [206, "bytes 10-13/16", "abcd", false],
  ] as const)(
    "verifies range %i %s and body %s",
    async (status, range, body, eof) => {
      const { bucket, request } = rangeRequest(status, range, body);
      await expect(importStore.read(claim, 4)).resolves.toEqual({
        bytes: new TextEncoder().encode(body),
        eof,
      });
      expect(bucket.from).toHaveBeenCalledExactlyOnceWith("core-imports");
      expect(request).toHaveBeenCalledWith("read", rangeOptions);
    },
  );

  it.each([
    [200, "bytes 10-13/14", "abcd", "invalid_import_range"],
    [206, "bytes 11-13/14", "abc", "invalid_import_range"],
    [206, "bytes 10-11/16", "ab", "invalid_import_range"],
    [206, "bytes 10-13/14", "abc", "invalid_import_length"],
    [206, "bytes 10-13/14", "abcde", "invalid_import_length"],
    [206, "bytes 10-13/*", "abcd", "invalid_import_range"],
  ])(
    "verifies range %i %s and body %s",
    async (status, range, body, reason) => {
      const { bucket, request } = rangeRequest(status, range, body);
      await expect(importStore.read(claim, 4)).rejects.toThrow(reason);
      expect(bucket.from).toHaveBeenCalledExactlyOnceWith("core-imports");
      expect(request).toHaveBeenCalledWith("read", rangeOptions);
    },
  );

  it("recognizes a missing upload on the first read and leaves transport errors retryable", async () => {
    const first = { ...claim, cursor: 0, byte_offset: 0 };

    const { client } = getAdminClient();
    assert.isNotNull(client);
    const from = vi.spyOn(client.storage, "from");
    const missing = { statusCode: "404", message: "Object not found" };

    const sign = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(missing, { status: 400 }))
      .mockResolvedValueOnce(Response.json(missing, { status: 400 }))
      .mockResolvedValueOnce(
        Response.json(
          { statusCode: "503", message: "Service unavailable" },
          { status: 400 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          { statusCode: "404", message: "Bucket not found" },
          { status: 400 },
        ),
      );

    vi.stubGlobal("fetch", sign);

    await expect(importStore.read(first, 10)).resolves.toEqual({
      problem: "upload_missing",
    });
    await expect(importStore.read(claim, 10)).rejects.toThrow(
      "import_read_failed",
    );
    await expect(importStore.read(first, 10)).rejects.toThrow(
      "import_read_failed",
    );
    await expect(importStore.read(first, 10)).rejects.toThrow(
      "import_read_failed",
    );
    expect(from.mock.calls).toEqual([
      ["core-imports"],
      ["core-imports"],
      ["core-imports"],
      ["core-imports"],
    ]);
    expect(sign).toHaveBeenCalledTimes(4);
  });

  it("recognizes an object that disappears between signing and the first download", async () => {
    const bucket = signingBucket();
    bucket.createSignedUrl.mockResolvedValue({
      data: { signedUrl: "read" },
      error: null,
    });
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));

    await expect(
      importStore.read({ ...claim, cursor: 0, byte_offset: 0 }, 10),
    ).resolves.toEqual({
      problem: "upload_missing",
    });
    await expect(importStore.read(claim, 10)).rejects.toThrow(
      "import_read_failed",
    );
    expect(bucket.from.mock.calls).toEqual([
      ["core-imports"],
      ["core-imports"],
    ]);
  });

  it("recognizes empty objects only at the initial offset", async () => {
    const bucket = signingBucket();
    bucket.createSignedUrl.mockResolvedValue({
      data: { signedUrl: "read" },
      error: null,
    });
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
    expect(bucket.from.mock.calls).toEqual([
      ["core-imports"],
      ["core-imports"],
    ]);
  });
});

describe("expired import files", () => {
  const purge: Claim = { ...claim, phase: "purge" };

  function storageApi(head: number, remove: Response = Response.json([])) {
    const calls: { method: string; url: string; body: unknown }[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        const method = init?.method ?? "GET";

        const body: unknown =
          method === "DELETE" ? await new Request(input, init).json() : null;

        calls.push({
          method,
          url: input instanceof Request ? input.url : String(input),
          body,
        });

        if (method === "DELETE") {
          return remove;
        }

        if (method === "HEAD") {
          return new Response(null, { status: head });
        }

        throw new Error("Unexpected import storage request");
      }),
    );

    return calls;
  }

  it("removes exactly the claimed file and confirms it is gone", async () => {
    const calls = storageApi(404, Response.json([{ name: object_key }]));
    await expect(importStore.remove(purge)).resolves.toBeUndefined();
    expect(calls.map((call) => call.method)).toEqual(["DELETE", "HEAD"]);
    expect(calls[0]?.url).toMatch(/\/object\/core-imports$/);
    expect(calls[0]?.body).toEqual({ prefixes: [object_key] });
    expect(calls[1]?.url).toMatch(
      new RegExp(`/object/core-imports/${object_key}$`),
    );
  });

  it("treats a file that is already gone as removed", async () => {
    storageApi(400);
    await expect(importStore.remove(purge)).resolves.toBeUndefined();
  });

  it.each([200, 503])(
    "fails when the file's absence is not confirmed (HEAD %i)",
    async (head) => {
      storageApi(head);
      await expect(importStore.remove(purge)).rejects.toThrow(
        "import_remove_unverified",
      );
    },
  );

  it("fails without the provider's message when storage refuses the removal", async () => {
    const calls = storageApi(
      404,
      Response.json(
        { statusCode: "500", error: "internal", message: "raw provider text" },
        { status: 500 },
      ),
    );

    await expect(importStore.remove(purge)).rejects.toThrow(
      /^import_remove_failed$/,
    );
    expect(calls.map((call) => call.method)).toEqual(["DELETE"]);
  });

  it.each([
    ["DELETE", "import_remove_failed"],
    ["HEAD", "import_remove_unverified"],
  ])(
    "gives up on a %s that Storage never answers, aborts it at the time limit, and counts the file as not removed",
    async (stall, code) => {
      vi.useFakeTimers();

      try {
        const aborted: string[] = [];

        vi.stubGlobal(
          "fetch",
          vi.fn<typeof fetch>(async (_input, init) => {
            const method = init?.method ?? "GET";

            if (method === stall) {
              return await new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener("abort", () => {
                  aborted.push(method);
                  reject(new Error("aborted"));
                });
              });
            }

            return method === "DELETE"
              ? Response.json([{ name: object_key }])
              : new Response(null, { status: 404 });
          }),
        );

        const removal = Promise.allSettled([importStore.remove(purge)]);

        await vi.advanceTimersByTimeAsync(IMPORT_REMOVE_TIMEOUT_MS);
        await expect(removal).resolves.toMatchObject([
          { status: "rejected", reason: { message: code } },
        ]);
        expect(aborted).toEqual([stall]);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("refuses a claim that is not a purge or names another batch's file", async () => {
    await expect(importStore.remove(claim)).rejects.toThrow(
      "invalid_import_purge",
    );
    await expect(
      importStore.remove({
        ...purge,
        object_key: `${randomUUID()}/${randomUUID()}/input.ndjson`,
      }),
    ).rejects.toThrow("invalid_import_key");
    await expect(
      importStore.remove({ ...purge, object_key: null }),
    ).rejects.toThrow("invalid_import_key");
  });
});
