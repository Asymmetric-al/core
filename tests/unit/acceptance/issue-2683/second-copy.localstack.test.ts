import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { Client } from "pg";
import sharp from "sharp";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import {
  finalizeMediaUpload,
  runDisposableMediaPurgeAndSweep,
  uploadEmailAsset,
} from "@asym/api/storage/media-store";
import { buildMediaStagingKey } from "@asym/api/storage/media-constants";
import type { AuthenticatedContext } from "@asym/auth/context";
import { getAdminClient } from "@asym/database/supabase/admin";

import {
  receiptFilePublication,
  receiptJsonSchema,
  receiptProjectionDigest,
} from "../../../../packages/api/src/receipt-files/publication";
import { storeReceiptFileIfAbsent } from "../../../../packages/api/src/storage/receipt-file-store";
import { isLoopbackDatabaseUrl } from "../../../../packages/env/src/database-url.mjs";
import { endClean, seeded } from "../issue-2681/wp8a-p2r1a-harness";
import { staff } from "../issue-2681/wp8a-rest1-harness";
import { receiptFiles } from "../issue-2681/wp8b-3-mail-file-fixture";

const API = process.env.STORED_FILES_IT_URL ?? "";
const DATABASE = process.env.STORED_FILES_IT_DATABASE_URL ?? "";
const S3_URL = process.env.STORED_FILES_IT_S3_URL ?? "";
const REGION = process.env.STORED_FILES_IT_S3_REGION ?? "";

const READY = Boolean(
  API &&
  DATABASE &&
  S3_URL &&
  REGION &&
  process.env.STORED_FILES_IT_SERVICE_KEY &&
  process.env.STORED_FILES_IT_S3_KEY_ID &&
  process.env.STORED_FILES_IT_S3_KEY,
);

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const LONG = 60_000;
const BUCKETS = ["cms-media", "gift-files", "email-assets"] as const;
const SECOND_STORE = `al2683-second-${randomUUID()}`;
const LATEST = "manifests/latest.json";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", process.env.STORED_FILES_IT_URL);
  vi.stubEnv(
    "SUPABASE_SERVICE_ROLE_KEY",
    process.env.STORED_FILES_IT_SERVICE_KEY,
  );
});

const pointerSchema = z.object({ manifest: z.string() });

const manifestSchema = z.object({
  completeTo: z.string(),
  files: z.array(
    z.object({
      bucket: z.string(),
      key: z.string(),
      sha256: z.string(),
      proof: z.string(),
    }),
  ),
});

const sha = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

test.runIf(process.env.GITHUB_JOB === "local-supabase" && !READY)(
  "requires the local stack's values (fails, never skips)",
  () => expect(READY).toBe(true),
);

function storageFront(
  answer: (
    incoming: IncomingMessage,
  ) => Promise<"pass" | "refuse" | { sendTo: string }>,
) {
  const forward = async (
    incoming: IncomingMessage,
    outgoing: ServerResponse,
  ) => {
    const verdict = await answer(incoming);

    if (verdict !== "pass") {
      incoming.resume();

      if (verdict === "refuse") {
        outgoing.writeHead(503).end();
      } else {
        outgoing.writeHead(307, { location: verdict.sendTo }).end();
      }

      return;
    }

    const upstream = new URL(incoming.url ?? "");

    const forwarded = request(
      {
        host: upstream.hostname,
        port: upstream.port,
        method: incoming.method,
        path: `${upstream.pathname}${upstream.search}`,
        headers: incoming.headers,
      },
      (reply) => {
        outgoing.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(outgoing);
      },
    );

    forwarded.on("error", () => {
      outgoing.destroy();
    });
    incoming.pipe(forwarded);
  };

  const server = createServer((incoming, outgoing) => {
    forward(incoming, outgoing).catch(() => {
      outgoing.destroy();
    });
  });

  return {
    async listen() {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      const { port } = z.object({ port: z.number() }).parse(address);

      return `http://127.0.0.1:${port}`;
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

describe.skipIf(!READY)(
  "AL-2683: a second copy of stored files on the local stack",
  { timeout: LONG },
  () => {
    const db = new Client({ connectionString: DATABASE });
    const tenants: string[] = [];
    const media = new Map<string, string>();

    const storage = () => {
      const { client, error } = getAdminClient();

      if (!client) {
        throw new Error(error);
      }

      return client.storage;
    };

    const store = (name: "source" | "copy", endpoint = S3_URL) => [
      `--${name}-endpoint`,
      endpoint,
      `--${name}-region`,
      REGION,
      `--${name}-key-id-env`,
      "STORED_FILES_IT_S3_KEY_ID",
      `--${name}-key-env`,
      "STORED_FILES_IT_S3_KEY",
    ];

    const database = ["--database-url-env", "STORED_FILES_IT_DATABASE_URL"];

    const copyArguments = (copyEndpoint?: string) => [
      "copy",
      ...database,
      ...store("source"),
      ...store("copy", copyEndpoint),
      "--copy-bucket",
      SECOND_STORE,
    ];

    const checkArguments = [
      "check",
      ...database,
      ...store("copy"),
      "--copy-bucket",
      SECOND_STORE,
      "--bytes",
    ];

    const restoreArguments = [
      "restore",
      ...database,
      "--target-url",
      API,
      "--target-service-key-env",
      "STORED_FILES_IT_SERVICE_KEY",
      ...store("copy"),
      "--copy-bucket",
      SECOND_STORE,
    ];

    function start(args: string[], proxy?: string) {
      const child = spawn(
        "bun",
        ["scripts/ops/stored-file-copy.mts", ...args],
        {
          cwd: ROOT,
          env: {
            ...process.env,
            ...(proxy !== undefined && { HTTP_PROXY: proxy }),
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );

      let output = "";
      child.stdout.on("data", (part) => {
        output += String(part);
      });
      child.stderr.on("data", (part) => {
        output += String(part);
      });

      const ended = once(child, "close").then(([status]) => ({
        status: z.number().nullable().parse(status),
        output,
      }));

      return { child, ended };
    }

    const run = (args: string[], proxy?: string) => start(args, proxy).ended;

    async function read(bucket: string, key: string) {
      const { data } = await storage().from(bucket).download(key);

      return data === null ? null : new Uint8Array(await data.arrayBuffer());
    }

    async function latest() {
      const pointer = await read(SECOND_STORE, LATEST);

      if (pointer === null) {
        return null;
      }

      const { manifest } = pointerSchema.parse(
        JSON.parse(new TextDecoder().decode(pointer)),
      );

      const bytes = await read(SECOND_STORE, manifest);
      assert.isNotNull(bytes);

      return {
        key: manifest,
        ...manifestSchema.parse(JSON.parse(new TextDecoder().decode(bytes))),
      };
    }

    async function names(bucket: string, prefix = "") {
      const { rows } = await db.query<{ name: string }>(
        `SELECT name FROM storage.objects
         WHERE bucket_id = $1 AND starts_with(name, $2)
           AND NOT starts_with(name, 'tmp/') ORDER BY name COLLATE "C"`,
        [bucket, prefix],
      );

      return rows.map(({ name }) => name);
    }

    async function receiptAnswers() {
      const { client } = getAdminClient();
      assert.isNotNull(client);

      const { rows } = await db.query(
        `SELECT r.tenant_id, r.storage_key, f.lines_snapshot
         FROM public.gift_receipt_files AS r
         JOIN public.gift_receipt_facts AS f
           ON f.tenant_id = r.tenant_id AND f.id = r.facts_id
         WHERE r.status = 'ready' AND r.tenant_id = ANY($1::uuid[])`,
        [tenants],
      );

      const receipts = z
        .array(
          z.object({
            tenant_id: z.string(),
            storage_key: z.string(),
            lines_snapshot: receiptJsonSchema,
          }),
        )
        .parse(rows);

      return await Promise.all(
        receipts.map((receipt) =>
          receiptFilePublication(
            client,
            receipt.tenant_id,
            receipt.storage_key,
            receipt.lines_snapshot,
          ),
        ),
      );
    }

    async function keepObjectRows() {
      const columns =
        "bucket_id, name, owner_id, version, metadata, user_metadata";

      const { rows } = await db.query<{ kept: string }>(
        `SELECT json_agg(kept)::text AS kept FROM (
           SELECT ${columns} FROM storage.objects WHERE bucket_id = ANY($1)
         ) AS kept`,
        [[...BUCKETS]],
      );

      return () =>
        db.query(
          `INSERT INTO storage.objects (${columns})
           SELECT ${columns}
           FROM json_populate_recordset(NULL::storage.objects, $1::json)`,
          [rows[0]?.kept],
        );
    }

    async function descriptions() {
      const { rows } = await db.query<{ file: string; type: string }>(
        `SELECT bucket_id || '/' || name AS file,
           jsonb_build_object('type', metadata->>'mimetype',
             'metadata', COALESCE(user_metadata, '{}'))::text AS type
         FROM storage.objects
         WHERE bucket_id = ANY($1) AND NOT starts_with(name, 'tmp/')`,
        [[...BUCKETS]],
      );

      return new Map(rows.map(({ file, type }) => [file, type]));
    }

    async function contents() {
      const found = new Map<string, string>();

      for (const bucket of BUCKETS) {
        for (const name of await names(bucket)) {
          const bytes = await read(bucket, name);
          assert.isNotNull(bytes);
          found.set(`${bucket}/${name}`, sha(bytes));
        }
      }

      return found;
    }

    async function remove(bucket: string, keys: string[]) {
      if (keys.length === 0) {
        return;
      }

      const { error } = await storage().from(bucket).remove(keys);
      assert.isNull(error);
    }

    const authOf = (
      tenantId: string,
      userId: string = randomUUID(),
      assignmentId: string = randomUUID(),
    ): AuthenticatedContext => ({
      userId,
      email: "al2683@example.test",
      tenantId,
      role: "admin",
      profileId: userId,
      isAuthenticated: true,
      memberships: [
        {
          tenantId,
          role: "staff",
          staffRole: "development",
          isActive: true,
          isTenantAdmin: false,
        },
      ],
      assignment: {
        assignmentId,
        userId,
        tenantId,
        revision: "rev-1",
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: false,
      },
    });

    async function uploadImage(tenantId: string, green: number) {
      const editor = await staff(db, { tenant: tenantId }, "development");
      const auth = authOf(tenantId, editor.user, editor.assignment);
      const assetId = randomUUID();

      const image = await sharp({
        create: {
          width: 1000,
          height: 700,
          channels: 3,
          background: { r: 30, g: green, b: 90 },
        },
      })
        .jpeg()
        .toBuffer();

      await db.query(
        `INSERT INTO public.media_assets
           (id, tenant_id, created_by, status, declared_byte_size, declared_mime_type)
         VALUES ($1, $2, $3, 'uploading', $4, 'image/jpeg')`,
        [assetId, tenantId, auth.userId, image.byteLength],
      );

      const { error } = await storage()
        .from("cms-media")
        .upload(buildMediaStagingKey(tenantId, assetId), image, {
          contentType: "image/jpeg",
        });

      expect(error).toBeNull();
      const asset = await finalizeMediaUpload(auth, { assetId, lane: "cms" });
      expect(asset.status).toBe("ready");
      assert.isNotNull(asset.masterKey);
      media.set(assetId, asset.masterKey);

      return assetId;
    }

    async function issueReceipt(label: string) {
      const receipts = receiptFiles(db);
      const { tenant } = await receipts.side(label);
      tenants.push(tenant);
      const { client } = getAdminClient();
      assert.isNotNull(client);

      for (const [object, bytes] of receipts.objects) {
        await storeReceiptFileIfAbsent(
          client,
          object.replace("gift-files/", ""),
          bytes,
          receiptProjectionDigest([]),
        );
      }

      return tenant;
    }

    beforeAll(async () => {
      assert(isLoopbackDatabaseUrl(DATABASE));
      await db.connect();

      const marker = await db.query<{ kind: string }>(
        "SELECT kind FROM platform.environment",
      );

      assert.deepEqual(marker.rows, [{ kind: "disposable" }]);

      const { error } = await storage().createBucket(SECOND_STORE, {
        public: false,
      });

      assert.isNull(error);
      const before = await run(copyArguments());
      assert.equal(
        before.status,
        0,
        `an earlier suite left a row whose file is gone: ${before.output}`,
      );

      for (const label of ["one", "two"]) {
        const tenant = await issueReceipt(label);
        await uploadImage(tenant, 120);
        await uploadEmailAsset(authOf(tenant), {
          templateId: null,
          extension: "png",
          contentType: "image/png",
          file: new File([`email image of ${label}`], "logo.png", {
            type: "image/png",
          }),
        });
      }
    }, LONG);

    afterAll(async () => {
      for (const bucket of BUCKETS) {
        const owned = (await names(bucket)).filter((name) =>
          tenants.some((tenant) => name.includes(tenant)),
        );

        await remove(bucket, owned);
      }

      await storage().emptyBucket(SECOND_STORE);
      await storage().deleteBucket(SECOND_STORE);
      await db.query(
        "DELETE FROM public.media_purge_claims WHERE tenant_id = ANY($1::uuid[])",
        [seeded.tenants],
      );
      await endClean(db);
      vi.unstubAllEnvs();
    }, LONG);

    it("writes nothing without --apply, and knows its own store by any spelling", async () => {
      const { status, output } = await run(copyArguments(`${S3_URL}/`));
      expect(status, output).toBe(0);
      expect(output).toMatch(/Would copy: \d+/);
      await expect(names(SECOND_STORE)).resolves.toEqual([]);
    });

    it("leaves no manifest when the store refuses a write half-way", async () => {
      let writes = 0;

      const front = storageFront(async ({ method }) => {
        writes += method === "PUT" ? 1 : 0;

        return method === "PUT" && writes > 2 ? "refuse" : "pass";
      });

      const { status, output } = await run(
        [...copyArguments(), "--apply"],
        await front.listen(),
      );

      front.close();
      expect(status, output).toBe(1);
      expect(writes).toBeGreaterThan(2);
      await expect(names(SECOND_STORE, "files/")).resolves.toHaveLength(2);
      await expect(latest()).resolves.toBeNull();
    });

    it("follows no redirect, whichever request the store sends on", async () => {
      for (const [name, isSentOn] of [
        ["GET", (url: string) => url.includes("/manifests/")],
        [
          "GET",
          (url: string, signed: boolean) => signed && url.includes("list-type"),
        ],
        ["PUT", () => true],
      ] as const) {
        const elsewhere: string[] = [];

        const front = storageFront(async ({ method, headers, url = "" }) => {
          if (url.includes("/elsewhere")) {
            elsewhere.push(url);

            return "refuse";
          }

          const signed =
            headers.authorization !== undefined ||
            url.includes("X-Amz-Signature");

          return method === name && isSentOn(url, signed)
            ? { sendTo: new URL("/elsewhere", url).href }
            : "pass";
        });

        const { status, output } = await run(
          [...copyArguments(), "--apply"],
          await front.listen(),
        );

        front.close();
        expect(status, output).toBe(1);
        expect(elsewhere).toEqual([]);
        expect(output).toContain("another address");
      }

      await expect(latest()).resolves.toBeNull();
    });

    it("stops the work when it loses the database session that holds the lock", async () => {
      const total = (await contents()).size;
      const reached = Promise.withResolvers<true>();
      const release = Promise.withResolvers<true>();
      let writes = 0;

      const front = storageFront(async ({ method }) => {
        if (method === "PUT") {
          writes += 1;
          reached.resolve(true);
          await release.promise;
        }

        return "pass";
      });

      const copy = start([...copyArguments(), "--apply"], await front.listen());

      try {
        await Promise.race([reached.promise, copy.ended]);
        await db.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
           WHERE application_name = 'stored-file-copy'`,
        );
        await sleep(500);
        release.resolve(true);
        const { status, output } = await copy.ended;
        expect(status, output).toBe(1);
        expect(output).toContain("connection");
      } finally {
        release.resolve(true);
        copy.child.kill("SIGKILL");
        front.close();
      }

      expect(writes).toBeLessThanOrEqual(4);
      expect(writes).toBeLessThan(total);
      await expect(latest()).resolves.toBeNull();
    });

    it("ends at once on a second signal while a query waits for a lock", async () => {
      const started: ReturnType<typeof start>[] = [];
      await db.query("BEGIN");

      try {
        await db.query(
          "LOCK TABLE public.gift_receipt_files IN ACCESS EXCLUSIVE MODE",
        );
        const copy = start(copyArguments());
        started.push(copy);
        const { child, ended } = copy;

        await expect
          .poll(
            async () => {
              const { rows } = await db.query(
                `SELECT 1 FROM pg_locks AS l
                 WHERE NOT l.granted
                   AND l.relation = 'public.gift_receipt_files'::regclass`,
              );

              return rows.length;
            },
            { timeout: 15_000 },
          )
          .toBe(1);
        child.kill("SIGINT");
        const waited = await Promise.race([ended, sleep(500, "waiting")]);
        expect(waited).toBe("waiting");
        child.kill("SIGTERM");
        const outcome = await Promise.race([ended, sleep(5000, "waiting")]);
        expect(outcome).toMatchObject({ status: 143 });
      } finally {
        for (const { child } of started) {
          child.kill("SIGKILL");
        }

        await db.query("ROLLBACK");
      }
    });

    it("leaves no manifest when it is stopped, and refuses a second run meanwhile", async () => {
      const reached = Promise.withResolvers<true>();
      const release = Promise.withResolvers<true>();

      const front = storageFront(async ({ method }) => {
        if (method === "PUT") {
          reached.resolve(true);
          await release.promise;
        }

        return "pass";
      });

      const first = start(
        [...copyArguments(), "--apply"],
        await front.listen(),
      );

      try {
        await Promise.race([reached.promise, first.ended]);
        const second = await run([...copyArguments(), "--apply"]);
        expect(second.status).toBe(1);
        expect(second.output).toContain("Another copy");
        first.child.kill("SIGTERM");
        release.resolve(true);
        const { status, output } = await first.ended;
        expect(status, output).toBe(143);
      } finally {
        release.resolve(true);
        first.child.kill("SIGKILL");
        front.close();
      }

      await expect(latest()).resolves.toBeNull();
    });

    it("copies every file of both organizations, checks it, and brings a wiped primary back byte for byte", async () => {
      const original = await contents();
      const described = await descriptions();
      expect(
        [...described.values()].filter((value) =>
          value.includes("receiptProjection"),
        ),
      ).toHaveLength(2);
      await expect(receiptAnswers()).resolves.toEqual([
        "permitted",
        "permitted",
      ]);
      const copied = await run([...copyArguments(), "--apply"]);
      expect(copied.status, copied.output).toBe(0);
      const manifest = await latest();
      assert.isNotNull(manifest);
      expect(
        new Map(
          manifest.files.map((file) => [
            `${file.bucket}/${file.key}`,
            file.sha256,
          ]),
        ),
      ).toEqual(original);

      for (const tenant of tenants) {
        const own = manifest.files.filter((file) => file.key.includes(tenant));
        expect(own.map((file) => file.bucket)).toEqual([
          "cms-media",
          "cms-media",
          "cms-media",
          "email-assets",
          "gift-files",
        ]);
      }

      const checked = await run(checkArguments);
      expect(checked.status, checked.output).toBe(0);
      const again = await run([...copyArguments(), "--apply"]);
      expect(again.output).toContain("Copied: 0\n");

      for (const bucket of BUCKETS) {
        await remove(bucket, await names(bucket));
      }

      expect((await contents()).size).toBe(0);
      const planned = await run(restoreArguments);
      expect(planned.output).toContain(`Would restore: ${original.size}`);
      expect((await contents()).size).toBe(0);
      const restored = await run([...restoreArguments, "--apply"]);
      expect(restored.status, restored.output).toBe(0);
      await expect(contents()).resolves.toEqual(original);
      await expect(descriptions()).resolves.toEqual(described);
      await expect(receiptAnswers()).resolves.toEqual([
        "permitted",
        "permitted",
      ]);
    });

    it("brings files back under the rows of a restored database", async () => {
      const original = await contents();
      const described = await descriptions();
      const putRowsBack = await keepObjectRows();

      for (const bucket of BUCKETS) {
        await remove(bucket, await names(bucket));
      }

      await putRowsBack();
      await expect(descriptions()).resolves.toEqual(described);
      const planned = await run(restoreArguments);
      expect(planned.status, planned.output).toBe(0);
      expect(planned.output).toContain(`Would restore: ${original.size}`);
      const restored = await run([...restoreArguments, "--apply"]);
      expect(restored.status, restored.output).toBe(0);
      await expect(contents()).resolves.toEqual(original);
      await expect(descriptions()).resolves.toEqual(described);
      await expect(receiptAnswers()).resolves.toEqual([
        "permitted",
        "permitted",
      ]);
    });

    it("finds and repairs a receipt that lost only its metadata", async () => {
      const described = await descriptions();
      await db.query(
        `UPDATE storage.objects SET user_metadata = NULL
         WHERE bucket_id = 'gift-files' AND name LIKE $1`,
        [`%${tenants[0]}%`],
      );
      const answers = await receiptAnswers();
      expect(answers.toSorted()).toEqual(["permitted", "withheld"]);

      for (const args of [checkArguments, [...copyArguments(), "--apply"]]) {
        const { status, output } = await run(args);
        expect(status, output).toBe(1);
        expect(output).toContain("custom metadata");
      }

      const planned = await run(restoreArguments);
      expect(planned.output).toContain("Would repair the metadata of: 1");
      const restored = await run([...restoreArguments, "--apply"]);
      expect(restored.status, restored.output).toBe(0);
      await expect(descriptions()).resolves.toEqual(described);
      await expect(receiptAnswers()).resolves.toEqual([
        "permitted",
        "permitted",
      ]);
    });

    it("names a missing file and changed bytes, and keeps the newest manifest", async () => {
      const before = await latest();
      const [tenant = ""] = tenants;
      const assetId = await uploadImage(tenant, 200);
      const key = media.get(assetId) ?? "";
      const good = await read("cms-media", key);
      assert.isNotNull(good);

      const damaged = Uint8Array.from(good);
      damaged[damaged.length - 1] = (damaged.at(-1) ?? 0) ^ 1;

      for (const [bytes, reason] of [
        [null, "missing"],
        [damaged, "do not match"],
      ] as const) {
        await remove("cms-media", [key]);

        if (bytes !== null) {
          await storage()
            .from("cms-media")
            .upload(key, bytes, { contentType: "image/jpeg" });
        }

        const { status, output } = await run([...copyArguments(), "--apply"]);
        expect(status).toBe(1);
        expect(output).toContain(
          `organization ${tenant}, bucket cms-media, key ${key}: `,
        );
        expect(output).toContain(reason);
        expect((await latest())?.key).toBe(before?.key);
      }

      await remove("cms-media", [key]);
      await storage()
        .from("cms-media")
        .upload(key, good, { contentType: "image/jpeg" });
      const repaired = await run([...copyArguments(), "--apply"]);
      expect(repaired.status, repaired.output).toBe(0);

      await storage()
        .from("cms-media")
        .update(key, damaged, { contentType: "image/jpeg" });
      const refused = await run([...restoreArguments, "--apply"]);
      expect(refused.status).toBe(1);
      expect(refused.output).toContain(`key ${key}: the Storage holds other`);
      const untouched = await read("cms-media", key);
      assert.isNotNull(untouched);
      expect(sha(untouched)).toBe(sha(damaged));
      await storage()
        .from("cms-media")
        .update(key, good, { contentType: "image/jpeg" });
    });

    it("removes a purged generation and keeps its newer one and everything else", async () => {
      const [tenant = "", other = ""] = tenants;

      const [assetId = ""] =
        [...media].find(([, key]) => key.startsWith(tenant)) ?? [];

      const oldKey = media.get(assetId) ?? "";
      const before = await names(SECOND_STORE, "files/");
      await db.query(
        `UPDATE public.media_assets SET status = 'deleted',
           deleted_at = now() - interval '36 days',
           purge_after = now() - interval '1 day' WHERE id = $1`,
        [assetId],
      );

      const files = before.flatMap((name) =>
        name.startsWith(`files/cms-media/${oldKey}`)
          ? [name.replace("files/cms-media/", "")]
          : [],
      );

      expect(files).toHaveLength(3);
      await remove("cms-media", files);
      const early = await run([...restoreArguments, "--apply"]);
      expect(early.status, early.output).toBe(0);
      expect(early.output).toContain("Restored: 3\n");
      const purge = await runDisposableMediaPurgeAndSweep({ tenantId: tenant });
      expect(purge.purged).toBe(1);
      await expect(read("cms-media", oldKey)).resolves.toBeNull();
      const late = await run([...restoreArguments, "--apply"]);
      await expect(read("cms-media", oldKey)).resolves.toBeNull();
      expect(late.status, late.output).toBe(0);
      expect(late.output).toContain("Restored: 0\n");
      expect(late.output).toContain(
        "Purged since the manifest and left out: 3\n",
      );
      const renewed = await uploadImage(tenant, 120);
      const newKey = media.get(renewed) ?? "";
      const contentOf = (key: string) => key.split("/").slice(0, 2);
      expect(newKey).not.toBe(oldKey);
      expect(contentOf(newKey)).toEqual(contentOf(oldKey));

      const { status, output } = await run([...copyArguments(), "--apply"]);
      expect(status, output).toBe(0);
      const after = await names(SECOND_STORE, "files/");
      const gone = before.filter((name) => !after.includes(name));
      expect(gone).toHaveLength(3);
      expect(gone).toContain(`files/cms-media/${oldKey}`);
      expect(
        gone.every((name) => name.startsWith(`files/cms-media/${oldKey}`)),
      ).toBe(true);
      expect(after).toContain(`files/cms-media/${newKey}`);
      expect(after.some((name) => name.includes(other))).toBe(true);
      const checked = await run(checkArguments);
      expect(checked.status, checked.output).toBe(0);
    });

    it("refuses an address that is not on this machine and a bucket the list does not name", async () => {
      const far = await run([
        ...copyArguments("https://al2683.example.test/storage/v1/s3"),
        "--apply",
      ]);

      expect(far.status).toBe(1);
      expect(far.output).toContain("--copy-endpoint must be");
      const unlisted = `al2683-unlisted-${randomUUID()}`;
      await storage().createBucket(unlisted, { public: false });

      try {
        const { status, output } = await run([...copyArguments(), "--apply"]);
        expect(status).toBe(1);
        expect(output).toContain(unlisted);
      } finally {
        await storage().deleteBucket(unlisted);
      }
    });
  },
);
