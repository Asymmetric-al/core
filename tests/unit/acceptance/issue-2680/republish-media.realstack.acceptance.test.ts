import { confirmPicture } from "./picture-fixture";
import { createHash, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  fixtureIds,
  fixtureSql,
  keepAs,
  lit,
  who,
} from "./harness";
import { claimSql } from "../issue-2676/site-fixture";

import type { Ids } from "./harness";
import { readColumn, readText } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const uuids = (values: string[]) =>
  values.length === 0
    ? "'{}'::uuid[]"
    : `array[${values.map((v) => `${lit(v)}::uuid`).join(",")}]`;

describe.skipIf(!ADMIN_URL)(
  "AL-2680 clause 1086: an image a republish drops is refused publicly at the next request unless another live page still uses it (real stack: pages published by a publisher through request_site_publish and by service_role through fulfil_site_publish; the media read asked as anon)",
  { timeout: 180_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id: Ids = fixtureIds();
    const queryAs = asRole(db, id);
    const writeAs = keepAs(db, id);
    const publisher = who(id, "UST", "mST", "TA");
    const site = randomUUID();
    const host = `republish.${id.TA}.example.org`;
    const assets = { x: randomUUID(), y: randomUUID() };

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
      await db.query(
        `insert into public.sites (id, tenant_id, name, is_default, status)
         values ($1, $2, 'Republish Site', false, 'active')`,
        [site, id.TA],
      );
      await db.query(claimSql({ host, tenant: id.TA, site }));

      for (const asset of Object.values(assets)) {
        await db.query(
          `insert into public.media_assets
             (id, tenant_id, status, declared_byte_size, declared_mime_type, mime_type,
              content_hash, master_key, byte_size, width, height, created_by)
           values ($1::uuid, $2, 'ready', 1000, 'image/webp', 'image/webp',
                   encode(sha256(convert_to($1::text, 'UTF8')), 'hex'), 'cms/' || $1::text,
                   1000, 10, 10, $3)`,
          [asset, id.TA, id.UST],
        );

        const answer = await writeAs(
          "authenticated",
          publisher,
          confirmPicture(id.TA, site, asset),
        );

        if (answer.code) {
          throw new Error(answer.message);
        }
      }
    }, 60_000);

    afterAll(async () => {
      await db.query("rollback").catch(() => undefined);
      await db.end();
    });

    const inSavepoint = async (body: () => Promise<void>) => {
      await db.query("savepoint republish");

      try {
        await body();
      } finally {
        await db.query("rollback to savepoint republish");
      }
    };

    const publish = async (
      doc: string,
      slug: string,
      media: string[],
    ): Promise<string> => {
      const version = randomUUID();

      const request = await writeAs(
        "authenticated",
        publisher,
        `select public.request_site_publish(
           ${lit(id.TA)}::uuid, ${lit(site)}::uuid, ${lit(doc)}::uuid, ${lit(version)}::uuid,
           ${lit(slug)}, 'standard', null::uuid, null::uuid, '{}'::uuid[], '{}'::uuid[],
           null::uuid, null::timestamptz, 'listed', 'en') as res`,
      );

      expect(request.code, request.message).toBeNull();
      const intent = readText(readColumn(request.rows[0], "res", "intent_id"));

      const fulfil = await writeAs(
        "service_role",
        {},
        `select public.fulfil_site_publish(
           ${lit(intent)}::uuid, ${lit(doc)}::uuid, ${lit(version)}::uuid, ${lit(slug)},
           ${lit(JSON.stringify({ title: slug, blocks: [] }))}::jsonb, ${uuids(media)},
           '{}'::uuid[], '{}'::uuid[], null::uuid, null::timestamptz, null::jsonb,
           ${lit(sha256(`${doc}:${version}`))}) as res`,
      );

      expect(fulfil.code, fulfil.message).toBeNull();

      const out = readColumn(fulfil.rows[0], "res");

      expect(readColumn(out, "already_fulfilled")).toBe(false);

      return readText(readColumn(out, "page_release_id"));
    };

    const admitted = async (asset: string) => {
      const r = await queryAs(
        "anon",
        {},
        `select tenant_id::text from public.admit_public_media(${lit(host)}, ${lit(asset)}::uuid)`,
      );

      expect(r.code, r.message).toBeNull();

      return r.rows.map((row) => row.tenant_id);
    };

    const headOf = async (doc: string) =>
      (
        await db.query<{ status: string; release_id: string | null }>(
          `select status, release_id::text from public.site_release_heads
            where tenant_id = $1 and site_id = $2 and doc_id = $3`,
          [id.TA, site, doc],
        )
      ).rows;

    const usesOf = async (asset: string) =>
      (
        await db.query(
          `select release_id::text from public.media_uses
            where tenant_id = $1 and asset_id = $2 order by release_id`,
          [id.TA, asset],
        )
      ).rows.map((row) => readText(readColumn(row, "release_id")));

    it("refuses the image a republish of the same page dropped, keeps admitting the image it kept, and keeps the older release and its use", () =>
      inSavepoint(async () => {
        const page = randomUUID();

        const first = await publish(page, "republish-one", [
          assets.x,
          assets.y,
        ]);

        await expect(admitted(assets.x)).resolves.toEqual([id.TA]);
        await expect(admitted(assets.y)).resolves.toEqual([id.TA]);

        const second = await publish(page, "republish-one", [assets.y]);
        expect(second).not.toBe(first);
        await expect(headOf(page)).resolves.toEqual([
          { status: "live", release_id: second },
        ]);
        await expect(usesOf(assets.x)).resolves.toEqual([first]);
        await expect(admitted(assets.x)).resolves.toEqual([]);
        await expect(admitted(assets.y)).resolves.toEqual([id.TA]);

        await publish(page, "republish-one", [assets.x]);
        await expect(admitted(assets.x)).resolves.toEqual([id.TA]);
      }));

    it("keeps admitting a dropped image while another live page still uses it, and refuses it once that page drops it too", () =>
      inSavepoint(async () => {
        const page = randomUUID();
        const other = randomUUID();
        await publish(page, "republish-two", [assets.x]);
        await publish(other, "republish-other", [assets.x]);
        await expect(admitted(assets.x)).resolves.toEqual([id.TA]);

        await publish(page, "republish-two", []);
        await expect(admitted(assets.x)).resolves.toEqual([id.TA]);

        await publish(other, "republish-other", []);
        await expect(usesOf(assets.x)).resolves.toHaveLength(2);
        await expect(admitted(assets.x)).resolves.toEqual([]);
      }));
  },
);
