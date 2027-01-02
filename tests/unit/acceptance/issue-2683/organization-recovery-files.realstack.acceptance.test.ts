import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  test,
} from "vitest";
import { z } from "zod";

import { startS3StoreServer } from "../../../fixtures/s3-store-server";
import { runCli } from "../../../../scripts/ops/organization-recovery.mts";
import { runCopy } from "../../../../scripts/ops/stored-file-copy/copy.mts";
import { connectSnapshotSource } from "../../../../scripts/ops/stored-file-copy/snapshot.mts";
import { createS3Store } from "../../../../scripts/ops/stored-file-copy/store.mts";
import type { FileStore } from "../../../../scripts/ops/stored-file-copy/store.mts";
import {
  dumpDatabase,
  restoreIntoNewServer,
} from "../../../../scripts/verify/backup-restore-proof.mjs";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  seedTwoTenants,
} from "../issue-2681/wp8a-rest1-harness";
import { receiptFiles, sha } from "../issue-2681/wp8b-3-mail-file-fixture";
import { rowsOf } from "../issue-2685/al813-skip-harness";
import { committed, connected } from "./outside-journal-bench";

const LONG = 240_000;
const SECOND_STORE = "second-copy";

const bytesOf = (text: string) => new TextEncoder().encode(text);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2683: an offline recovery rehearsal reads every media file and receipt of one organization",
  { timeout: LONG },
  () => {
    let db: Client;
    let restored: Awaited<ReturnType<typeof restoreIntoNewServer>> | undefined;
    let server: Awaited<ReturnType<typeof startS3StoreServer>>;
    let tenants: string[] = [];
    let mine: Awaited<ReturnType<typeof filesOf>>;
    let theirs: Awaited<ReturnType<typeof filesOf>>;
    const primary = new Map<string, Uint8Array>();

    async function keep(bucket: string, key: string, bytes: Uint8Array) {
      primary.set(`${bucket}/${key}`, bytes);
      await rowsOf(
        db,
        "INSERT INTO storage.objects (bucket_id, name) VALUES ($1, $2) RETURNING id",
        [bucket, key],
      );

      return `files/${bucket}/${key}`;
    }

    async function filesOf(
      tenant: string,
      receipt: { key: string },
      receiptBytes: Uint8Array | undefined,
    ) {
      assert.isDefined(receiptBytes);
      const photo = bytesOf(`photo of ${tenant}`);
      const small = bytesOf(`small photo of ${tenant}`);
      const master = `${tenant}/${sha(photo)}`;
      const variant = `${master}-w320`;

      await rowsOf(
        db,
        `INSERT INTO public.media_assets
           (tenant_id, status, declared_byte_size, declared_mime_type, mime_type,
            content_hash, master_key, variants, byte_size, width, height)
         VALUES ($1, 'ready', $2, 'image/png', 'image/png', $3, $4, $5::jsonb, $2, 640, 480)
         RETURNING id`,
        [
          tenant,
          photo.byteLength,
          sha(photo),
          master,
          JSON.stringify({
            w320: {
              key: variant,
              width: 320,
              height: 240,
              byte_size: small.byteLength,
              mime_type: "image/png",
              sha256: sha(small),
            },
          }),
        ],
      );

      return {
        master: await keep("cms-media", master, photo),
        variant: await keep("cms-media", variant, small),
        receipt: await keep("gift-files", receipt.key, receiptBytes),
        logo: await keep(
          "email-assets",
          `email-assets/${tenant}/draft/Jane Donor.png`,
          bytesOf(`logo of ${tenant}`),
        ),
      };
    }

    async function verify(organization: string) {
      assert.isDefined(restored);
      const lines: string[] = [];

      const status = await runCli(
        [
          "verify-files",
          "--organization",
          organization,
          "--copy-url-env",
          "COPY",
          "--files-endpoint",
          server.endpoint,
          "--files-key-id-env",
          "KEY_ID",
          "--files-key-env",
          "KEY",
          "--files-bucket",
          SECOND_STORE,
          "--confirm-offline-copy",
        ],
        {
          env: { COPY: restored.url, KEY_ID: "id", KEY: "key" },
          log: (line) => {
            lines.push(line);
          },
        },
      );

      return { status, report: lines.join("\n") };
    }

    function damage(key: string, change: (text: string) => string | null) {
      const before = server.held.get(key);
      assert.isDefined(before);
      const after = change(before);

      if (after === null) {
        server.held.delete(key);
      } else {
        server.held.set(key, after);
      }

      onTestFinished(() => {
        server.held.set(key, before);
      });
    }

    beforeAll(async () => {
      db = await connected(ADMIN_URL);
      server = await startS3StoreServer(SECOND_STORE);
      const { A, B } = await committed(db, () => seedTwoTenants(db));
      tenants = [A.tenant, B.tenant];
      const receipts = receiptFiles(db);
      const first = await receipts.posted(A);
      const second = await receipts.posted(B);

      mine = await filesOf(
        A.tenant,
        first,
        receipts.objects.get(`gift-files/${first.key}`),
      );
      theirs = await filesOf(
        B.tenant,
        second,
        receipts.objects.get(`gift-files/${second.key}`),
      );

      const source = await connectSnapshotSource(ADMIN_URL);

      const read =
        (bucket: string): FileStore["read"] =>
        async (key) => {
          const bytes = primary.get(`${bucket}/${key}`);

          return bytes ? { bytes, contentType: "image/png" } : null;
        };

      const refuse = async () => {
        throw new Error("The primary is only read.");
      };

      try {
        const copied = await runCopy({
          source,
          primary: (bucket) => ({
            read: read(bucket),
            write: refuse,
            remove: refuse,
            list: async () =>
              new Map(
                [...primary].flatMap(([name, bytes]) =>
                  name.startsWith(`${bucket}/`)
                    ? [[name.slice(bucket.length + 1), bytes.byteLength]]
                    : [],
                ),
              ),
          }),
          copy: createS3Store({
            endpoint: server.endpoint,
            region: "us-east-1",
            accessKeyId: "id",
            secretAccessKey: "key",
            bucket: SECOND_STORE,
          }),
          apply: true,
        });

        assert.deepEqual(copied.failures, []);
        assert.equal(copied.copied, 8);
      } finally {
        await source.close();
      }

      const dump = dumpDatabase(ADMIN_URL);
      restored = await restoreIntoNewServer(dump).finally(() => dump.remove());
    }, LONG);

    afterAll(async () => {
      restored?.stop();
      server.close();

      const logins = z
        .array(z.object({ id: z.string() }))
        .parse(
          await rowsOf(
            db,
            "SELECT DISTINCT user_id AS id FROM authz.memberships WHERE tenant_id = ANY ($1::uuid[])",
            [tenants],
          ),
        );

      await rowsOf(
        db,
        "DELETE FROM storage.objects WHERE bucket_id = 'email-assets' AND split_part(name, '/', 2) = ANY ($1::text[])",
        [tenants],
      );
      await removeTenantsAndLogins(db, {
        tenants,
        users: logins.map(({ id }) => id),
      });
      await db.end();
    }, LONG);

    it("passes for both organizations, with exact counts and no name a person chose", async () => {
      const held = new Map(server.held);

      for (const tenant of tenants) {
        const { status, report } = await verify(tenant);
        expect(status, report).toBe(0);
        expect(report).toContain("Media (cms-media): 2 of 2 verified");
        expect(report).toContain("Receipts (gift-files): 1 of 1 verified");
        expect(report).toContain(
          "Email images (email-assets): 1 of 1 verified",
        );
        expect(report).toContain("Failures: 0");
        expect(report).not.toMatch(/Jane|@/u);
      }

      expect(server.held).toEqual(held);
    });

    it.each([
      ["media file", "master", "cms-media"],
      ["media variant", "variant", "cms-media"],
      ["receipt", "receipt", "gift-files"],
    ] as const)(
      "fails when a %s is missing, cut off or changed, and passes for the other organization",
      async (_name, which, bucket) => {
        const key = mine[which];
        const shown = key.slice("files/".length + bucket.length + 1);

        for (const [change, problem] of [
          [() => null, "missing"],
          [(text: string) => text.slice(0, -1), "another size"],
          [(text: string) => `#${text.slice(1)}`, "other bytes"],
        ] as const) {
          damage(key, change);
          const { status, report } = await verify(tenants[0] ?? "");
          expect(status).toBe(1);
          expect(report).toContain("Failures: 1");
          expect(report).toContain(`- ${bucket}, ${shown}: ${problem}`);
          server.held.set(key, primaryText(key));
        }

        damage(key, () => null);
        await expect(verify(tenants[1] ?? "")).resolves.toMatchObject({
          status: 0,
        });
      },
    );

    const primaryText = (key: string) =>
      new TextDecoder().decode(primary.get(key.slice("files/".length)));

    it("is not failed by another organization's lost files, and doesn't name them", async () => {
      damage(theirs.receipt, () => null);
      damage(theirs.master, () => null);
      const { status, report } = await verify(tenants[0] ?? "");
      expect(status).toBe(0);
      expect(report).not.toContain(tenants[1]);
      await expect(verify(tenants[1] ?? "")).resolves.toMatchObject({
        status: 1,
      });
    });

    it("refuses a restored row that names another organization's file", async () => {
      assert.isDefined(restored);
      const copy = await connected(restored.url);
      const key = theirs.variant.slice("files/cms-media/".length);

      try {
        await rowsOf(
          copy,
          `UPDATE public.media_assets
              SET variants = jsonb_set(variants, '{w320,key}', to_jsonb($2::text))
            WHERE tenant_id = $1`,
          [tenants[0], key],
        );
        const { status, report } = await verify(tenants[0] ?? "");
        expect(status).toBe(1);
        expect(report).toContain("outside the organization");
        expect(report).not.toContain(tenants[1]);
      } finally {
        await rowsOf(
          copy,
          `UPDATE public.media_assets
              SET variants = jsonb_set(variants, '{w320,key}', to_jsonb($2::text))
            WHERE tenant_id = $1`,
          [tenants[0], mine.variant.slice("files/cms-media/".length)],
        );
        await copy.end();
      }
    });

    it("refuses an organization that the copy doesn't know", async () => {
      await expect(verify(randomUUID())).rejects.toThrow(
        "The copy has no such organization.",
      );
    });
  },
);
