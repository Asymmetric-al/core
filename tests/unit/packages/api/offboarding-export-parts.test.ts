import { createHash } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  archiveBytes,
  planArchive,
} from "../../../../packages/api/src/operator/offboarding-export/archive";
import type { OffboardingEntry } from "../../../../packages/api/src/operator/offboarding-export/contract";
import { createOffboardingDownloadRoute } from "../../../../packages/api/src/operator/offboarding-export/download";
import { runOffboardingStep } from "../../../../packages/api/src/operator/offboarding-export/run-step";
import {
  collectBytes,
  MemoryExportStorage,
} from "../../acceptance/issue-2683/memory-export-storage";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

const LIMIT = 4096;
const TENANT = "00000000-0000-4000-8000-0000000000a1";
const EXPORT_ID = "00000000-0000-4000-8000-0000000000e1";
const CLAIM = "00000000-0000-4000-8000-0000000000f1";
const FOLDER = `${TENANT}/${EXPORT_ID}/`;

const MANIFEST = {
  exportId: EXPORT_ID,
  tenantId: TENANT,
  startedAt: "2027-01-02T03:04:05+00:00",
};

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const finishSchema = z.object({
  p_sha256: z.string().nullable(),
  p_byte_size: z.number().nullable(),
  p_parts: z
    .array(
      z.strictObject({
        index: z.number(),
        key: z.string(),
        bytes: z.number(),
        sha256: z.string(),
      }),
    )
    .nullable(),
  p_problem: z.string().nullable(),
});

type Finish = z.infer<typeof finishSchema>;

function exportOf(files: { key: string; bytes: Buffer }[], limit = LIMIT) {
  const storage = new MemoryExportStorage(limit);

  const entry = {
    kind: "files",
    files: files.map(({ key, bytes }) => {
      storage.put({ bucket: "cms-media", key, bytes });

      return {
        bucket: "cms-media",
        key,
        recordedSha256: null,
        missing: false,
        sha256: sha256(bytes),
        byteSize: bytes.byteLength,
      };
    }),
  } satisfies OffboardingEntry;

  const finishes: Finish[] = [];

  const rpc = async (name: string, args: unknown) => {
    if (name === "claim_tenant_offboarding_step") {
      return {
        data: {
          status: "running",
          tenantId: TENANT,
          step: {
            kind: "archive",
            claimId: CLAIM,
            name: "archive:tar:000001",
            manifest: MANIFEST,
          },
        },
        error: null,
      };
    }

    if (name === "tenant_offboarding_entries") {
      return { data: { status: "running", entries: [entry] }, error: null };
    }

    const finish = finishSchema.parse(args);
    finishes.push(finish);

    return {
      data: { status: finish.p_problem ? "failed" : "ready", recorded: true },
      error: null,
    };
  };

  const run = async () => {
    const outcome = await runOffboardingStep({
      // @ts-expect-error -- the step calls nothing but rpc
      client: { rpc },
      storage,
      exportId: EXPORT_ID,
      maxPartBytes: limit,
    });

    return { outcome, finish: finishes.at(-1) };
  };

  const whole = async () =>
    await collectBytes(
      archiveBytes(
        storage,
        planArchive(MANIFEST, [entry]),
        Date.parse(MANIFEST.startedAt) / 1000,
      ),
    );

  return { storage, run, whole };
}

const picture = (name: string, size: number) => ({
  key: `${TENANT}/${name}`,
  bytes: Buffer.alloc(size, `${name} `),
});

const largeExport = () =>
  exportOf([picture("one.png", 9000), picture("two.png", 5000)]);

const partsIn = (storage: MemoryExportStorage) =>
  [...storage.objects.keys()].filter((name) =>
    name.startsWith(`tenant-exports/${FOLDER}`),
  );

async function finished() {
  const built = largeExport();
  const { finish } = await built.run();

  if (!finish?.p_parts) {
    throw new Error("The archive was not finished");
  }

  return { ...built, finish, parts: finish.p_parts };
}

async function download(storage: MemoryExportStorage, finish: Finish) {
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(new Request(input, init).url);

      if (pathname === "/auth/v1/user") {
        return Response.json({ id: CLAIM });
      }

      expect(pathname).toBe(
        "/rest/v1/rpc/read_offboarding_export_for_download",
      );

      return Response.json({
        export_id: EXPORT_ID,
        tenant_id: TENANT,
        archive_parts: finish.p_parts,
        archive_sha256: finish.p_sha256,
        archive_size_bytes: finish.p_byte_size,
      });
    },
  );

  return await createOffboardingDownloadRoute(async () => storage)(
    new NextRequest(
      `https://admin.asymmetric.al/api/offboarding-exports/${EXPORT_ID}/download`,
      {
        headers: {
          host: "admin.asymmetric.al",
          authorization: "Bearer a-session",
        },
      },
    ),
    { params: Promise.resolve({ exportId: EXPORT_ID }) },
  );
}

beforeEach(() =>
  stubSupabasePublicEnv("https://example.supabase.co", "anon-key"),
);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("AL-2683: an archive larger than one Storage object may be", () => {
  it("is stored in parts that each fit, and finishes with the digest of the whole", async () => {
    const { storage, run, whole } = largeExport();
    const archive = await whole();
    expect(archive.byteLength).toBeGreaterThan(LIMIT * 3);

    const { outcome, finish } = await run();
    const parts = finish?.p_parts ?? [];

    expect(outcome).toMatchObject({ status: "ready" });
    expect(finish).toMatchObject({
      p_sha256: sha256(archive),
      p_byte_size: archive.byteLength,
      p_problem: null,
    });
    expect(parts.map(({ index, key }) => [index, key])).toEqual(
      parts.map((_part, n) => [
        n + 1,
        `${FOLDER}archive.part-${String(n + 1).padStart(5, "0")}.bin`,
      ]),
    );
    expect(parts).toHaveLength(Math.ceil(archive.byteLength / LIMIT));

    const stored = parts.map(({ key, bytes, sha256: recorded }) => {
      const object = storage.objects.get(`tenant-exports/${key}`);
      expect(object?.byteLength).toBe(bytes);
      expect(bytes).toBeLessThanOrEqual(LIMIT);
      expect(object && sha256(object)).toBe(recorded);

      return object ?? Buffer.alloc(0);
    });

    expect(Buffer.concat(stored).equals(archive)).toBe(true);
  });

  it("uses one part, recorded the same way, when the archive fits", async () => {
    const { storage, run, whole } = exportOf([picture("one.png", 10)]);
    const archive = await whole();
    const { finish } = await run();

    expect(finish?.p_parts).toEqual([
      {
        index: 1,
        key: `${FOLDER}archive.part-00001.bin`,
        bytes: archive.byteLength,
        sha256: sha256(archive),
      },
    ]);
    expect(partsIn(storage)).toHaveLength(1);
  });

  it("carries on after an interrupted upload, and keeps the parts already stored", async () => {
    const { storage, run, whole } = largeExport();

    storage.beforeWrite = async (key) => {
      if (key.endsWith("part-00003.bin")) {
        throw new Error("Storage went away");
      }
    };

    await expect(run()).rejects.toThrow("Storage went away");
    expect(partsIn(storage)).toHaveLength(2);

    storage.beforeWrite = null;
    const { outcome, finish } = await run();

    expect(outcome).toMatchObject({ status: "ready" });
    expect(finish?.p_sha256).toBe(sha256(await whole()));
    expect(new Set(storage.writes).size).toBe(storage.writes.length);
  });

  it("fails when other bytes are stored where a part belongs", async () => {
    const { storage, run } = largeExport();
    storage.put({
      bucket: "tenant-exports",
      key: `${FOLDER}archive.part-00002.bin`,
      bytes: Buffer.from("other bytes"),
    });

    const { outcome, finish } = await run();

    expect(outcome).toMatchObject({ status: "failed" });
    expect(finish).toMatchObject({
      p_sha256: null,
      p_parts: null,
      p_problem: "another archive is stored under this export",
    });
  });
});

describe("AL-2683: the download of an archive stored in parts", () => {
  it("sends one archive, byte for byte, and no Storage address", async () => {
    const { storage, whole, finish, parts } = await finished();
    const archive = await whole();
    storage.reads.length = 0;

    const response = await download(storage, finish);
    const received = Buffer.from(await response.arrayBuffer());

    expect(response.status).toBe(200);
    expect(received.equals(archive)).toBe(true);
    expect(sha256(received)).toBe(finish.p_sha256);
    expect(storage.reads).toEqual(
      parts.map(({ key }) => `tenant-exports/${key}`),
    );
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-disposition": `attachment; filename="organization-export-${EXPORT_ID}.tar"`,
      "content-length": String(archive.byteLength),
    });
    expect(JSON.stringify([...response.headers])).not.toMatch(
      /storage|tenant-exports|supabase|location/i,
    );
  });

  it("asks for the next part only once the one before was sent", async () => {
    const { storage, finish } = await finished();
    storage.reads.length = 0;

    const response = await download(storage, finish);
    expect(storage.reads.length).toBeLessThanOrEqual(2);
    await response.body?.cancel();
    expect(storage.reads.length).toBeLessThanOrEqual(2);
  });

  it.each<[string, string, (bytes: Buffer) => Buffer | null]>([
    [
      "changed",
      "differs from its record",
      (bytes) => Buffer.from(bytes).fill("x", 100, 101),
    ],
    ["cut short", "differs from its record", (bytes) => bytes.subarray(0, -1)],
    [
      "longer",
      "longer than its record",
      (bytes) => Buffer.concat([bytes, Buffer.from("x")]),
    ],
    ["gone", "archive is missing", () => null],
  ])("breaks off when a middle part is %s", async (_case, reason, damage) => {
    const { storage, finish, parts } = await finished();
    const name = `tenant-exports/${parts[1]?.key}`;
    const damaged = damage(storage.objects.get(name) ?? Buffer.alloc(0));

    if (damaged) {
      storage.objects.set(name, damaged);
    } else {
      storage.objects.delete(name);
    }

    const response = await download(storage, finish);
    let received = 0;

    await expect(async () => {
      for await (const chunk of response.body ?? []) {
        received += chunk.byteLength;
      }
    }).rejects.toThrow(reason);
    expect(received).toBeLessThan(LIMIT * 2);
  });

  it("breaks off when sound parts do not make the recorded archive", async () => {
    const { storage, finish } = await finished();

    const response = await download(storage, {
      ...finish,
      p_sha256: "0".repeat(64),
    });

    await expect(response.arrayBuffer()).rejects.toThrow(
      "differs from its record",
    );
  });

  it("answers 503 when the first part is gone", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    const { storage, finish, parts } = await finished();
    storage.objects.delete(`tenant-exports/${parts[0]?.key}`);

    await expect(download(storage, finish)).resolves.toMatchObject({
      status: 503,
    });
  });
});
