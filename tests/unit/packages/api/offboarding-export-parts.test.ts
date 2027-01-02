import { createHash } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { OffboardingEntry } from "../../../../packages/api/src/operator/offboarding-export/contract";
import { createOffboardingDownloadRoute } from "../../../../packages/api/src/operator/offboarding-export/download";
import { runOffboardingStep } from "../../../../packages/api/src/operator/offboarding-export/run-step";
import { MemoryExportStorage } from "../../acceptance/issue-2683/memory-export-storage";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

const LIMIT = 4096;
const WHOLE = 1024 * 1024;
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

const saveSchema = z.object({
  p_plan: z.json().nullable(),
  p_progress: z.looseObject({ nextPartIndex: z.number() }).nullable(),
});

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
  const saves: string[] = [];
  let plan: z.infer<typeof saveSchema>["p_plan"] = null;
  let progress: z.infer<typeof saveSchema>["p_progress"] = null;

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
            plan,
            progress,
          },
        },
        error: null,
      };
    }

    if (name === "save_tenant_offboarding_archive") {
      const sent = JSON.stringify(args);
      const saved = saveSchema.parse(JSON.parse(sent));
      plan ??= saved.p_plan;
      progress = saved.p_progress;
      saves.push(progress ? `part ${progress.nextPartIndex - 1}` : "plan");

      return { data: { status: "running", saved: true }, error: null };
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

  const step = async () => {
    const outcome = await runOffboardingStep({
      // @ts-expect-error -- the step calls nothing but rpc
      client: { rpc },
      storage,
      exportId: EXPORT_ID,
      maxPartBytes: limit,
    });

    return { outcome, finish: finishes.at(-1) };
  };

  const run = async () => {
    let answer = await step();

    while (answer.outcome.status === "running") {
      answer = await step();
    }

    return answer;
  };

  const whole = async (): Promise<Buffer> => {
    const other = exportOf(files, WHOLE);
    await other.step();

    return (
      other.storage.objects.get(
        `tenant-exports/${FOLDER}archive.part-00001.bin`,
      ) ?? Buffer.alloc(0)
    );
  };

  return { storage, step, run, whole, saves };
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

function stalledStream() {
  const pulled = vi.fn();
  const cancelled = vi.fn();

  const stream = new ReadableStream<Uint8Array>(
    {
      async pull() {
        pulled();
        await new Promise(() => {});
      },
      cancel: cancelled,
    },
    { highWaterMark: 0 },
  );

  return { stream, pulled, cancelled };
}

async function readToEnd(
  reader: ReadableStreamDefaultReader<Uint8Array> | undefined,
) {
  let ended = !reader;

  while (!ended) {
    const next = await reader?.read();
    ended = next?.done ?? true;
  }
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

  it("writes one part in each call, and never asks again for what it has read", async () => {
    const { storage, step, whole, saves } = exportOf([
      picture("one.png", 600),
      picture("two.png", 700),
      picture("long.png", 9000),
      picture("empty.png", 0),
    ]);

    const parts = Math.ceil((await whole()).byteLength / LIMIT);
    expect(parts).toBeGreaterThan(3);

    for (let n = 1; n < parts; n += 1) {
      await expect(step()).resolves.toMatchObject({
        outcome: { status: "running", step: { recorded: true } },
      });
      expect(partsIn(storage)).toHaveLength(n);
    }

    const { outcome, finish } = await step();
    expect(outcome.status).toBe("ready");
    expect(finish?.p_sha256).toBe(sha256(await whole()));
    expect(saves).toEqual([
      "plan",
      ...Array.from({ length: parts - 1 }, (_part, n) => `part ${n + 1}`),
    ]);

    const readOf = (name: string) =>
      storage.ranges
        .filter((range) => range.name === `cms-media/${TENANT}/${name}`)
        .map(({ from, to }) => [from, to]);

    expect(readOf("one.png")).toEqual([[0, 600]]);
    expect(readOf("two.png")).toEqual([[0, 700]]);
    expect(readOf("empty.png")).toEqual([[0, 0]]);

    const long = readOf("long.png");
    expect(long.length).toBeGreaterThan(1);
    expect(long.map(([from]) => from)).toEqual([
      0,
      ...long.slice(0, -1).map(([, to]) => to),
    ]);
    expect(long.at(-1)?.[1]).toBe(9000);
    expect(storage.reads.join("\n")).not.toContain("archive.part-");
  });

  it.each([512, 513, 1000, 1024, 1536, 4096, 5000])(
    "makes the same archive from parts of %i bytes",
    async (limit) => {
      const { storage, run, whole } = exportOf(
        [
          picture("a.png", 511),
          picture("b.png", 512),
          picture("c.png", 513),
          picture("d.png", 0),
          picture("e.png", 3000),
        ],
        limit,
      );

      const { finish } = await run();
      const archive = await whole();

      const joined = Buffer.concat(
        (finish?.p_parts ?? []).map(
          ({ key }) =>
            storage.objects.get(`tenant-exports/${key}`) ?? Buffer.alloc(0),
        ),
      );

      expect(joined.equals(archive)).toBe(true);
      expect(finish?.p_sha256).toBe(sha256(archive));
    },
  );

  it.each<[string, (bytes: Buffer) => Buffer | null]>([
    ["changed", (bytes) => Buffer.from(bytes).fill("x", 8999)],
    ["became shorter", (bytes) => bytes.subarray(0, 4000)],
    ["became longer", (bytes) => Buffer.concat([bytes, Buffer.from("x")])],
    ["vanished", () => null],
  ])(
    "fails when a file that spans parts %s between two calls",
    async (_case, change) => {
      const { storage, step, run } = exportOf([picture("one.png", 9000)]);
      await step();
      const name = `cms-media/${TENANT}/one.png`;
      const changed = change(storage.objects.get(name) ?? Buffer.alloc(0));

      if (changed) {
        storage.objects.set(name, changed);
      } else {
        storage.objects.delete(name);
      }

      const { outcome, finish } = await run();
      expect(outcome.status).toBe("failed");
      expect(finish?.p_problem).toMatch(
        /one\.png (?:changed after it was read|is no longer stored)$/,
      );
    },
  );

  it("does not blame the file when Storage ignores the range it was asked for", async () => {
    const { storage, step } = exportOf([picture("one.png", 9000)]);
    const read = storage.read.bind(storage);

    vi.spyOn(storage, "read").mockImplementation(
      async (bucket, key, tenantId) => await read(bucket, key, tenantId),
    );

    await expect(step()).rejects.toThrow("more than the bytes");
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
    const read = storage.ranges.length;
    const { outcome, finish } = await run();
    expect(storage.ranges[read]?.from).toBeGreaterThan(0);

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

  it.each([1, 2])(
    "stops reading part %i at once when the recipient cancels while Storage is stalled",
    async (stalledPart) => {
      const { storage, finish, parts } = await finished();
      const stalled = stalledStream();
      const key = parts[stalledPart - 1]?.key;

      vi.spyOn(storage, "readArchivePart").mockImplementation(async (asked) =>
        asked === key
          ? stalled.stream
          : await storage.read("tenant-exports", asked),
      );

      const response = await download(storage, finish);
      const reader = response.body?.getReader();
      const received = readToEnd(reader);
      await vi.waitFor(() => expect(stalled.pulled).toHaveBeenCalledOnce());
      expect(stalled.cancelled).not.toHaveBeenCalled();

      await reader?.cancel("the recipient left");
      await vi.waitFor(() => expect(stalled.cancelled).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(stalled.stream.locked).toBe(false));
      await received;
    },
  );

  it("drops a part that Storage opens only after the recipient cancelled", async () => {
    const { storage, finish, parts } = await finished();
    const stalled = stalledStream();
    const opening = Promise.withResolvers<ReadableStream<Uint8Array>>();
    const asked = vi.fn();

    vi.spyOn(storage, "readArchivePart").mockImplementation(async (key) => {
      if (key !== parts[1]?.key) {
        return await storage.read("tenant-exports", key);
      }

      asked();

      return await opening.promise;
    });

    const response = await download(storage, finish);
    const reader = response.body?.getReader();
    const received = readToEnd(reader);
    await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce());
    await reader?.cancel("the recipient left");
    opening.resolve(stalled.stream);

    await vi.waitFor(() => expect(stalled.cancelled).toHaveBeenCalledOnce());
    await received;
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
