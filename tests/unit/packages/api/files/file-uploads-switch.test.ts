import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FileKind } from "../../../../../packages/api/src/files/kinds";

const SWITCH = "UNSCANNED_FILE_UPLOADS_ENABLED";
const TENANT = "11111111-1111-4111-8111-111111111111";
const FILE = "22222222-2222-4222-8222-222222222222";
const RECORD = `/${TENANT}/${FILE}`;
const BYTES = new TextEncoder().encode("Date,Amount\n");

const SHA256 =
  "7fbe8d0eb5764e0cd9ea22d0be2c5b0fa8a5f2f2ad5fc3b7d3d3f8d3d8c0b1a2";

const KINDS = ["bank_statement", "opening_evidence"] as const;

const CLOSED = {
  status: 409,
  code: "file_uploads_closed",
  message:
    "Files can’t be added yet. Asym can’t scan files for viruses yet, so this stays closed until it can.",
};

const network = vi.fn<typeof fetch>();

const paths = () =>
  network.mock.calls.map(
    ([input, init]) => new URL(new Request(input, init).url).pathname,
  );

const stored = {
  bucket: "private-files",
  object_key: RECORD.slice(1),
  content_type: "text/csv",
  byte_size: BYTES.byteLength,
};

const answers = new Map<RegExp, () => Response>([
  [
    /\/rpc\/start_/u,
    () =>
      Response.json({
        file_id: FILE,
        bucket: stored.bucket,
        object_key: stored.object_key,
      }),
  ],
  [/\/rpc\/pending_/u, () => Response.json({ status: "ready" })],
  [
    /\/rpc\/open_/u,
    () =>
      Response.json({
        opened: true,
        file_name: "kept.csv",
        sha256: SHA256,
        ...stored,
      }),
  ],
  [
    /\/object\/upload\/sign\//u,
    () => Response.json({ url: `/object/upload/sign${RECORD}?token=one` }),
  ],
  [/\/object\//u, () => new Response(BYTES)],
  [/\/rpc\/due_file_cleanup/u, () => Response.json([])],
]);

async function storeWith(value: string | undefined) {
  vi.stubEnv(SWITCH, value);
  vi.resetModules();

  const { createBearerSessionClient } =
    await import("../../../../../packages/api/src/shared/request-session-client");

  const store =
    await import("../../../../../packages/api/src/storage/media-store");

  const session = createBearerSessionClient(
    new NextRequest("https://admin.example.test/api", {
      headers: { authorization: "Bearer someone" },
    }),
    null,
  );

  if (!session) {
    throw new Error("Expected a session");
  }

  return {
    start: async (kind: FileKind) =>
      await store.startPrivateFile(session, kind, {
        fileName: "kept.csv",
        contentType: "text/csv",
        byteSize: BYTES.byteLength,
      }),
    check: async (kind: FileKind) =>
      await store.checkPrivateFile(session, kind, FILE),
    open: async (kind: FileKind) =>
      await store.openPrivateFile(session, kind, FILE),
    cleanUp: async () => await store.cleanUpPrivateFiles(),
  };
}

beforeEach(() => {
  vi.stubEnv("SKIP_ENV_VALIDATION", "1");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "offline-public");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-files");
  network.mockReset();
  network.mockImplementation(async (input, init) => {
    const { pathname } = new URL(new Request(input, init).url);
    const answer = [...answers].find(([path]) => path.test(pathname))?.[1];

    if (!answer) {
      throw new Error(`Unexpected request ${pathname}`);
    }

    return answer();
  });
  vi.stubGlobal("fetch", network);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("AL-2437: adding a private file while files can't be scanned", () => {
  it.each([undefined, "", "false", "1", "yes", "TRUE"])(
    "stays closed for every kind when the switch is %j, and asks neither the database nor Storage",
    async (value) => {
      const store = await storeWith(value);

      for (const kind of KINDS) {
        await expect(store.start(kind)).rejects.toMatchObject(CLOSED);
        await expect(store.check(kind)).rejects.toMatchObject(CLOSED);
      }

      expect(network).not.toHaveBeenCalled();
    },
  );

  it.each(KINDS)("starts and checks a %s when it is true", async (kind) => {
    const store = await storeWith("true");
    await expect(store.start(kind)).resolves.toMatchObject({ fileId: FILE });
    await expect(store.check(kind)).resolves.toBeUndefined();
    expect(paths()).toHaveLength(3);
  });

  it("still opens a kept file and cleans up while it is closed", async () => {
    const store = await storeWith(undefined);

    for (const kind of KINDS) {
      await expect(store.open(kind)).resolves.toMatchObject({
        fileName: "kept.csv",
        byteSize: BYTES.byteLength,
      });
    }

    await expect(store.cleanUp()).resolves.toEqual({
      discarded: 0,
      removed: 0,
    });
  });
});

describe("AL-2437: the switch in the settings", () => {
  const settingWith = async (value: string) => {
    vi.stubEnv("SKIP_ENV_VALIDATION", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "offline-public");
    vi.stubEnv(SWITCH, value);
    vi.resetModules();

    const { serverEnv } =
      await import("../../../../../packages/env/src/schema");

    return serverEnv.UNSCANNED_FILE_UPLOADS_ENABLED;
  };

  it("is off when it is unset, and on only for true", async () => {
    await expect(settingWith("")).resolves.toBe(false);
    await expect(settingWith("false")).resolves.toBe(false);
    await expect(settingWith("true")).resolves.toBe(true);
  });

  it("refuses any other value by its name", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(settingWith("yes")).rejects.toThrow(/environment/iu);
    expect(JSON.stringify(logged.mock.calls)).toContain(SWITCH);
    logged.mockRestore();
  });
});
