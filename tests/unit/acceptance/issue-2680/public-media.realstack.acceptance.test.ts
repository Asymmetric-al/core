import { readRequiredRow, readText } from "../../../fixtures/pg-results";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import type { QueryResultRow } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, migration } from "./harness";
import {
  admissionIds,
  insertRelease,
  platformOperator,
  releaseFor,
  releaseState,
  seedAdmission,
} from "./public-admission-fixture";
import { insertSameDocumentRelease } from "./same-document-release";

import type { Seeded } from "./public-admission-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const MEDIA_READ = "public.admit_public_media(text,uuid)";
const WORKER_FRAME = "public.read_public_worker_frame(text,text,uuid)";

const MEDIA_TABLES = [
  "site_domains",
  "sites",
  "tenants",
  "site_release_heads",
  "site_releases",
  "media_assets",
  "media_uses",
  "missionaries",
  "parties",
  "ministry_profile_revisions",
  "posts",
  "funds",
] as const;

const PRIVILEGES = [
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "TRUNCATE",
  "REFERENCES",
  "TRIGGER",
  "MAINTAIN",
] as const;

const FUNCTION_METADATA = `select pg_catalog.pg_get_userbyid(p.proowner) as owner,
                      p.prosecdef as definer,
                      p.provolatile as volatility,
                      p.proparallel as parallel,
                      p.proconfig as config,
                      pg_catalog.pg_get_function_identity_arguments(p.oid) as args,
                      pg_catalog.pg_get_function_result(p.oid) as result,
                      p.proacl::text as acl,
                      pg_catalog.md5(p.prosrc) as source
                 from pg_catalog.pg_proc as p
                where p.oid = pg_catalog.to_regprocedure($1)`;

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 4f part 1: anonymous admission of public media on the real database",
  { timeout: 180_000 },
  () => {
    const id = admissionIds();
    const db = new Client({ connectionString: ADMIN_URL });
    let seeded: Seeded;

    const migrationText = () =>
      readFileSync(migration("_wp7_4f_public_media"), "utf-8");

    const pages: Record<string, string> = {};

    const assets = {
      about: randomUUID(),
      a3: randomUUID(),
      b: randomUUID(),
      withdrawn: randomUUID(),
      superseded: randomUUID(),
      photo: randomUUID(),
      update: randomUUID(),
      foreignPhoto: randomUUID(),
      unused: randomUUID(),
    };

    const revisions = { ok: randomUUID(), foreign: randomUUID() };
    const posts = { ok: randomUUID() };

    const insertAsset = (asset: string, tenant: string) =>
      db.query(
        `insert into public.media_assets
           (id, tenant_id, status, declared_byte_size, declared_mime_type, mime_type,
            content_hash, master_key, byte_size, width, height, created_by)
         values ($1::uuid, $2, 'ready', 1000, 'image/png', 'image/png',
                 encode(sha256(convert_to($4::text, 'UTF8')), 'hex'), 'cms/' || $4::text,
                 1000, 10, 10, $3)`,
        [asset, tenant, id.user, asset],
      );

    const releaseUse = (tenant: string, asset: string, release: string) =>
      db.query(
        `insert into public.media_uses (tenant_id, asset_id, release_id, created_by)
         values ($1, $2, $3, $4)`,
        [tenant, asset, release, id.user],
      );

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      seeded = await seedAdmission(db, id);
      Object.assign(pages, seeded.releases);
      pages["a3 /a3-page"] = await insertRelease(db, id, {
        tenant: id.TA,
        site: id.sites.a3,
        path: "/a3-page",
        kind: "page",
      });
      pages["/superseded"] = await insertRelease(db, id, {
        tenant: id.TA,
        site: id.sites.a,
        path: "/superseded",
        kind: "page",
      });
      pages["/replacement"] = await insertRelease(db, id, {
        tenant: id.TA,
        site: id.sites.a,
        path: "/replacement",
        kind: "page",
      });
      pages["b /w-foreign"] = await insertRelease(db, id, {
        tenant: id.TB,
        site: id.sites.b,
        path: "/w-foreign",
        kind: "page",
        subject: { kind: "missionary", worker: id.workers.foreign },
      });

      await db.query("set local session_replication_role = replica");

      for (const [asset, tenant] of [
        [assets.about, id.TA],
        [assets.a3, id.TA],
        [assets.b, id.TB],
        [assets.withdrawn, id.TA],
        [assets.superseded, id.TA],
        [assets.photo, id.TA],
        [assets.update, id.TA],
        [assets.foreignPhoto, id.TB],
        [assets.unused, id.TA],
      ] as const) {
        await insertAsset(asset, tenant);
      }

      await releaseUse(id.TA, assets.about, releaseFor(pages, "/about-us"));
      await releaseUse(id.TA, assets.a3, pages["a3 /a3-page"]);
      await releaseUse(id.TB, assets.b, releaseFor(pages, "b /b-only"));
      await releaseUse(
        id.TA,
        assets.withdrawn,
        releaseFor(pages, "/withdrawn"),
      );
      await releaseUse(id.TA, assets.superseded, pages["/superseded"]);

      await db.query(
        `insert into public.ministry_profile_revisions
           (id, tenant_id, ministry_assignment_id, author_user_id, story, tagline,
            display_name, photo_asset_id, review_state)
         values ($1, $2, $3, $4, 'Story', 'Tagline', 'Profile name', $5, 'approved'),
                ($6, $7, $8, $4, 'Story B', 'Tagline B', 'Profile B', $9, 'approved')`,
        [
          revisions.ok,
          id.TA,
          id.workers.ok,
          id.user,
          assets.photo,
          revisions.foreign,
          id.TB,
          id.workers.foreign,
          assets.foreignPhoto,
        ],
      );
      await db.query(
        `insert into public.media_uses (tenant_id, asset_id, profile_revision_id, created_by)
         values ($1, $2, $3, $4), ($5, $6, $7, $4)`,
        [
          id.TA,
          assets.photo,
          revisions.ok,
          id.user,
          id.TB,
          assets.foreignPhoto,
          revisions.foreign,
        ],
      );
      await db.query(
        `insert into public.posts
           (id, tenant_id, ministry_assignment_id, title, content, status, visibility,
            review_state, worker_withheld, created_at, updated_at)
         values ($1, $2, $3, 'Update', 'Update body', 'published', 'public',
                 'approved', false, now(), now())`,
        [posts.ok, id.TA, id.workers.ok],
      );
      await db.query(
        `insert into public.media_uses (tenant_id, asset_id, post_id, content_version, created_by)
         select p.tenant_id, $2, p.id, p.content_version, $3
           from public.posts as p where p.id = $1`,
        [posts.ok, assets.update, id.user],
      );
      await db.query("set local session_replication_role = origin");
    }, 180_000);

    afterAll(async () => {
      await db.query("rollback").catch(() => undefined);
      await db.end();
    });

    async function read<T extends QueryResultRow>(
      sql: string,
      params: unknown[] = [],
      role?: string,
    ): Promise<T[]> {
      await db.query("savepoint read");

      try {
        if (role) {
          await db.query(`set local role ${role}`);
        }

        return (await db.query<T>(sql, params)).rows;
      } finally {
        await db.query("rollback to savepoint read");
      }
    }

    async function within<T>(run: () => Promise<T>): Promise<T> {
      await db.query("savepoint change");

      try {
        return await run();
      } finally {
        await db.query("rollback to savepoint change");
      }
    }

    const replica = async (sql: string, params: unknown[]) => {
      await db.query("set local session_replication_role = replica");
      await db.query(sql, params);
      await db.query("set local session_replication_role = origin");
    };

    const admit = (host: string | null, asset: string | null, role = "anon") =>
      read<{ tenant_id: string }>(
        "select * from public.admit_public_media($1, $2)",
        [host, asset],
        role,
      );

    const admitted = async (host: string, asset: string) =>
      (await admit(host, asset)).map((row) => row.tenant_id);

    const withdrawHead = (site: string, path: string) =>
      db.query(
        `update public.site_release_heads
            set status = 'withdrawn', release_id = null, withdrawal_cause = 'manual'
          where site_id = $1 and path = $2`,
        [site, path],
      );

    describe("the three kinds of public image", () => {
      it("admits a live release's image on a name of its own Site, and never on the organization's other Site or another organization's name", async () => {
        await expect(admitted(id.hosts.a, assets.about)).resolves.toEqual([
          id.TA,
        ]);
        await expect(admitted(id.hosts.a3, assets.about)).resolves.toEqual([]);
        await expect(admitted(id.hosts.b, assets.about)).resolves.toEqual([]);
        await expect(admitted(id.hosts.a3, assets.a3)).resolves.toEqual([
          id.TA,
        ]);
        await expect(admitted(id.hosts.a, assets.a3)).resolves.toEqual([]);
        await expect(admitted(id.hosts.b, assets.b)).resolves.toEqual([id.TB]);
        await expect(admitted(id.hosts.a, assets.b)).resolves.toEqual([]);
      });

      it("admits a worker's approved profile photo on the Site where the worker has a live page, and nowhere else", async () => {
        await expect(admitted(id.hosts.a, assets.photo)).resolves.toEqual([
          id.TA,
        ]);
        await expect(admitted(id.hosts.a3, assets.photo)).resolves.toEqual([]);
        await expect(admitted(id.hosts.b, assets.photo)).resolves.toEqual([]);
        await expect(
          admitted(id.hosts.b, assets.foreignPhoto),
        ).resolves.toEqual([id.TB]);
        await expect(
          admitted(id.hosts.a, assets.foreignPhoto),
        ).resolves.toEqual([]);
      });

      it("admits the image of a worker's approved public update on the Site where the worker has a live page, and nowhere else", async () => {
        await expect(admitted(id.hosts.a, assets.update)).resolves.toEqual([
          id.TA,
        ]);
        await expect(admitted(id.hosts.a3, assets.update)).resolves.toEqual([]);
        await expect(admitted(id.hosts.b, assets.update)).resolves.toEqual([]);
      });

      it.each([
        ["closed", "is_active = false"],
        ["hidden", "public_visibility = 'hidden'"],
      ])(
        "keeps the image of a live page that gives to a fund, as the page itself, once the fund is %s (AL-2671 FR-100)",
        async (_state, change) => {
          await within(async () => {
            const image = randomUUID();
            await db.query("set local session_replication_role = replica");
            await insertAsset(image, id.TA);
            await releaseUse(id.TA, image, releaseFor(pages, "/f-open"));
            await db.query("set local session_replication_role = origin");
            await expect(admitted(id.hosts.a, image)).resolves.toEqual([id.TA]);
            await db.query(`update public.funds set ${change} where id = $1`, [
              id.funds.open,
            ]);
            await expect(admitted(id.hosts.a, image)).resolves.toEqual([id.TA]);
          });
        },
      );

      it("reads the name as admission does, whatever its case, trailing dot or port", async () => {
        for (const host of [
          id.hosts.a.toUpperCase(),
          `${id.hosts.a}.`,
          `${id.hosts.a}:443`,
        ]) {
          await expect(admitted(host, assets.about), host).resolves.toEqual([
            id.TA,
          ]);
        }
      });

      it("answers anon, authenticated and service_role alike", async () => {
        for (const role of ["anon", "authenticated", "service_role"]) {
          expect(
            (await admit(id.hosts.a, assets.photo, role)).map(
              (row) => row.tenant_id,
            ),
            role,
          ).toEqual([id.TA]);
        }
      });
    });

    describe("every refusal answers no row", () => {
      it("an image no public use names, an unknown asset, an unknown name, a name not yet active, an account-only name and a missing argument", async () => {
        await expect(admitted(id.hosts.a, assets.unused)).resolves.toEqual([]);
        await expect(admitted(id.hosts.a, randomUUID())).resolves.toEqual([]);

        for (const host of [
          id.hosts.unknown,
          id.hosts.ready,
          id.hosts.account,
        ]) {
          await expect(admitted(host, assets.about), host).resolves.toEqual([]);
        }

        await expect(admit(null, assets.about)).resolves.toEqual([]);
        await expect(admit(id.hosts.a, null)).resolves.toEqual([]);
        await expect(admit("x".repeat(400), assets.about)).resolves.toEqual([]);
      });

      it("a withdrawn page's image, and the image of a page whose head now holds another release, of another page or of the same page (D-18, AL-2680: every earlier assertion is kept; the head had moved only to another page's release, so a read admitting a use from any release of the head's page passed, and a newer release of the same page that drops the image must now refuse it while another live page's use admits it)", async () => {
        await expect(admitted(id.hosts.a, assets.withdrawn)).resolves.toEqual(
          [],
        );
        await expect(admitted(id.hosts.a, assets.superseded)).resolves.toEqual([
          id.TA,
        ]);
        await within(async () => {
          await replica(
            "update public.site_release_heads set release_id = $3 where site_id = $1 and path = $2",
            [id.sites.a, "/superseded", pages["/replacement"]],
          );
          await expect(
            admitted(id.hosts.a, assets.superseded),
          ).resolves.toEqual([]);
        });
        await within(async () => {
          await insertSameDocumentRelease(db, releaseFor(pages, "/superseded"));
          await expect(
            admitted(id.hosts.a, assets.superseded),
          ).resolves.toEqual([]);
          await releaseUse(
            id.TA,
            assets.superseded,
            releaseFor(pages, "/about-us"),
          );
          await expect(
            admitted(id.hosts.a, assets.superseded),
          ).resolves.toEqual([id.TA]);
        });
        await within(async () => {
          await withdrawHead(id.sites.a, "/about-us");
          await expect(admitted(id.hosts.a, assets.about)).resolves.toEqual([]);
        });
      });

      it.each(["contained", "failed", "uploading", "deleted"])(
        "an image whose custody is %s",
        async (status) => {
          await within(async () => {
            await replica(
              `update public.media_assets
                  set status = $2::text,
                      deleted_at = case when $2::text = 'deleted' then now() end,
                      purge_after = case when $2::text = 'deleted' then now() + interval '35 days' end
                where id = any($1::uuid[])`,
              [[assets.about, assets.photo, assets.update], status],
            );

            for (const asset of [assets.about, assets.photo, assets.update]) {
              await expect(admitted(id.hosts.a, asset), asset).resolves.toEqual(
                [],
              );
            }
          });
        },
      );

      it.each([
        ["partners only", "visibility = 'partners_only'"],
        ["withheld", "worker_withheld = true"],
        ["not approved", "review_state = 'submitted'"],
        ["not published", "status = 'draft'"],
        ["at a newer content version", "content_version = content_version + 1"],
      ])("an update image whose update is %s", async (_label, change) => {
        await within(async () => {
          await replica(`update public.posts set ${change} where id = $1`, [
            posts.ok,
          ]);
          await expect(admitted(id.hosts.a, assets.update)).resolves.toEqual(
            [],
          );
        });
      });

      it("a profile photo whose revision is safety-withdrawn, or superseded by a newer approved revision", async () => {
        await within(async () => {
          await replica(
            "update public.ministry_profile_revisions set safety_withdrawn = true where id = $1",
            [revisions.ok],
          );
          await expect(admitted(id.hosts.a, assets.photo)).resolves.toEqual([]);
        });
        await within(async () => {
          await replica(
            `update public.ministry_profile_revisions set review_state = 'withdrawn' where id = $1;`,
            [revisions.ok],
          );
          await replica(
            `insert into public.ministry_profile_revisions
               (tenant_id, ministry_assignment_id, author_user_id, story, tagline,
                display_name, photo_asset_id, review_state)
             values ($1, $2, $3, 'New', 'New', 'New', null, 'approved')`,
            [id.TA, id.workers.ok, id.user],
          );
          await expect(admitted(id.hosts.a, assets.photo)).resolves.toEqual([]);
        });
      });

      it.each([
        ["restricted", "security_level = 'restricted'"],
        ["high risk", "security_level = 'high_risk'"],
        ["do-not-publish", "do_not_publish = true"],
      ])(
        "a %s worker's profile photo and update image",
        async (_label, change) => {
          await within(async () => {
            await replica(`update public.parties set ${change} where id = $1`, [
              id.parties.ok,
            ]);

            for (const asset of [assets.photo, assets.update]) {
              await expect(admitted(id.hosts.a, asset), asset).resolves.toEqual(
                [],
              );
            }
          });
        },
      );

      it("a restricted worker on a link-only page: the page is served, the photo and update images are not", async () => {
        await within(async () => {
          await replica(
            `update public.ministry_profile_revisions
                set ministry_assignment_id = $2 where id = $1`,
            [revisions.ok, id.workers.restricted],
          );
          await replica(
            "update public.posts set ministry_assignment_id = $2 where id = $1",
            [posts.ok, id.workers.restricted],
          );
          await expect(
            read(
              "select 1 from public.admit_public_request($1, '/w-restricted-link')",
              [id.hosts.a],
              "anon",
            ),
          ).resolves.toHaveLength(1);

          for (const asset of [assets.photo, assets.update]) {
            await expect(admitted(id.hosts.a, asset), asset).resolves.toEqual(
              [],
            );
          }
        });
      });

      it("a worker's photo and update images once the worker's page on that Site is withdrawn, while the Site's own images stay", async () => {
        await within(async () => {
          await withdrawHead(id.sites.a, "/w-ok");

          for (const asset of [assets.photo, assets.update]) {
            await expect(admitted(id.hosts.a, asset), asset).resolves.toEqual(
              [],
            );
          }

          await expect(admitted(id.hosts.a, assets.about)).resolves.toEqual([
            id.TA,
          ]);
        });
      });

      it("every image of an inactive Site, and of a suspended organization", async () => {
        await within(async () => {
          await db.query(
            "update public.sites set is_default = false, status = 'inactive' where id = $1",
            [id.sites.a],
          );

          for (const asset of [assets.about, assets.photo, assets.update]) {
            await expect(admitted(id.hosts.a, asset), asset).resolves.toEqual(
              [],
            );
          }

          await expect(admitted(id.hosts.a3, assets.a3)).resolves.toEqual([
            id.TA,
          ]);
        });
        await within(async () => {
          await db.query(
            "update public.tenants set status = 'suspended' where id = $1",
            [id.TA],
          );

          for (const asset of [assets.about, assets.a3, assets.photo]) {
            await expect(admitted(id.hosts.a, asset), asset).resolves.toEqual(
              [],
            );
          }

          await expect(admitted(id.hosts.a3, assets.a3)).resolves.toEqual([]);
        });
      });
    });

    it("refuses a page and its images while the organization is suspended, then admits the same release and images once it is active again, with no new release or use (AL-2671 FR-66)", async () => {
      await within(async () => {
        const images = [assets.about, assets.photo, assets.update];

        const page = () =>
          read<{ release_id: string }>(
            "select release_id from public.admit_public_request($1, '/about-us')",
            [id.hosts.a],
            "anon",
          );

        const uses = () =>
          read(
            "select asset_id, release_id, profile_revision_id, post_id from public.media_uses where tenant_id = $1 order by id",
            [id.TA],
          );

        const setStatus = await platformOperator(db);
        const releasesBefore = await releaseState(db, id.TA);
        const usesBefore = await uses();
        const live = [{ release_id: releaseFor(pages, "/about-us") }];
        await expect(page()).resolves.toEqual(live);

        for (const asset of images) {
          await expect(admitted(id.hosts.a, asset), asset).resolves.toEqual([
            id.TA,
          ]);
        }

        await setStatus(id.TA, "suspended");
        await expect(page()).resolves.toEqual([]);

        for (const asset of images) {
          await expect(admitted(id.hosts.a, asset), asset).resolves.toEqual([]);
        }

        await setStatus(id.TA, "active");
        await expect(page()).resolves.toEqual(live);

        for (const asset of images) {
          await expect(admitted(id.hosts.a, asset), asset).resolves.toEqual([
            id.TA,
          ]);
        }

        await expect(releaseState(db, id.TA)).resolves.toEqual(releasesBefore);
        await expect(uses()).resolves.toEqual(usesBefore);
      });
    });

    describe("the worker frame carries the approved photo", () => {
      it("returns the approved profile's photo asset ID with the frame, and none once the revision is safety-withdrawn", async () => {
        const frame = () =>
          read<{ worker_id: string; photo_asset_id: string | null }>(
            "select worker_id, photo_asset_id from public.read_public_worker_frame($1, '/w-ok', $2)",
            [id.hosts.a, pages["/w-ok"]],
            "anon",
          );

        await expect(frame()).resolves.toEqual([
          { worker_id: id.workers.ok, photo_asset_id: assets.photo },
        ]);
        await within(async () => {
          await replica(
            "update public.ministry_profile_revisions set safety_withdrawn = true where id = $1",
            [revisions.ok],
          );
          await expect(frame()).resolves.toEqual([
            { worker_id: id.workers.ok, photo_asset_id: null },
          ]);
        });
      });

      describe("names the photo only when admit_public_media admits it on that name, and still renders the rest", () => {
        const fullFrame = () =>
          read<{
            worker_id: string;
            name: string | null;
            tagline: string | null;
            story: string | null;
            updates: unknown;
            photo_asset_id: string | null;
          }>(
            "select * from public.read_public_worker_frame($1, '/w-ok', $2)",
            [id.hosts.a, pages["/w-ok"]],
            "anon",
          );

        it.each([
          [
            "contained by staff",
            () =>
              replica(
                "update public.media_assets set status = 'contained' where id = $1",
                [assets.photo],
              ),
          ],
          [
            "left with no use: the revision's use of it is gone",
            () =>
              replica(
                "delete from public.media_uses where profile_revision_id = $1 and asset_id = $2",
                [revisions.ok, assets.photo],
              ),
          ],
          [
            "another organization's image placed in the revision",
            () =>
              replica(
                "update public.ministry_profile_revisions set photo_asset_id = $2 where id = $1",
                [revisions.ok, assets.foreignPhoto],
              ),
          ],
        ])(
          "returns NULL for a photo %s, with the same name, tagline, story and updates",
          async (_label, change) => {
            const [before] = await fullFrame();
            const name: unknown = expect.any(String);
            expect(before).toMatchObject({
              worker_id: id.workers.ok,
              name,
              tagline: "Tagline",
              story: "Story",
              photo_asset_id: assets.photo,
            });
            expect(readRequiredRow(before).updates).toEqual([
              expect.objectContaining({ title: "Update" }),
            ]);
            await within(async () => {
              await change();
              await expect(fullFrame()).resolves.toEqual([
                { ...before, photo_asset_id: null },
              ]);
            });
          },
        );
      });
    });

    describe("grants and the tables beneath", () => {
      it("admit_public_media is a postgres-owned STABLE definer with an empty search path, two arguments and one column", async () => {
        await expect(read(FUNCTION_METADATA, [MEDIA_READ])).resolves.toEqual([
          expect.objectContaining({
            owner: "postgres",
            definer: true,
            volatility: "s",
            config: ['search_path=""'],
            args: "p_host text, p_asset_id uuid",
            result: "TABLE(tenant_id uuid)",
          }),
        ]);
      });

      it("the worker frame keeps its marks and adds photo_asset_id last", async () => {
        await expect(read(FUNCTION_METADATA, [WORKER_FRAME])).resolves.toEqual([
          expect.objectContaining({
            owner: "postgres",
            definer: true,
            volatility: "s",
            parallel: "u",
            config: ['search_path=""'],
            args: "p_host text, p_path text, p_release_id uuid",
            result:
              "TABLE(worker_id uuid, name text, tagline text, story text, updates jsonb, photo_asset_id uuid)",
          }),
        ]);
      });

      it.each([MEDIA_READ, WORKER_FRAME])(
        "%s may be executed by anon, authenticated and service_role, and not PUBLIC",
        async (signature) => {
          const rows = await read<{ grantees: string[] }>(
            `select coalesce(array_agg(case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end
                                       order by case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end), '{}') as grantees
               from pg_proc p, aclexplode(p.proacl) a
              where p.oid = $1::regprocedure
                and a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner`,
            [signature],
          );

          expect(readRequiredRow(rows[0]).grantees).toEqual([
            "anon",
            "authenticated",
            "service_role",
          ]);
        },
      );

      it.each(MEDIA_TABLES)(
        "leaves anon, and every role anon is a member of, no privilege on %s or any of its columns",
        async (table) => {
          const rows = await read(
            `select r.rolname, p.privilege
               from pg_roles r
              cross join unnest($2::text[]) as p(privilege)
              where pg_has_role('anon', r.oid, 'MEMBER')
                and (has_table_privilege(r.oid, ('public.' || $1)::regclass, p.privilege)
                     or (p.privilege in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
                         and exists (select 1 from pg_attribute a
                                      where a.attrelid = ('public.' || $1)::regclass
                                        and a.attnum > 0 and not a.attisdropped
                                        and has_column_privilege(r.oid, a.attrelid, a.attnum, p.privilege))))`,
            [table, PRIVILEGES],
          );

          expect(rows).toEqual([]);
        },
      );

      it("anon reads none of the tables beneath directly", async () => {
        for (const table of ["media_assets", "media_uses"]) {
          await db.query("savepoint direct");

          try {
            await db.query("set local role anon");
            await expect(
              db.query(`select 1 from public.${table} limit 1`),
              table,
            ).rejects.toThrow(/permission denied/);
          } finally {
            await db.query("rollback to savepoint direct");
          }
        }
      });
    });

    describe("the migration", () => {
      it("is one transaction under a five-second lock timeout, reloads the schema after it, and replaces no function in place", () => {
        const text = migrationText();
        expect(text.match(/^BEGIN;$/gm)).toHaveLength(1);
        expect(text.match(/^COMMIT;$/gm)).toHaveLength(1);
        expect(text).toMatch(/^SET LOCAL lock_timeout = '5s';$/m);
        expect(text).toMatch(
          /^COMMIT;\nSELECT pg_notify\('pgrst', 'reload schema'\);\s*$/m,
        );
        expect(text).not.toMatch(/CREATE OR REPLACE FUNCTION/);
      });

      it("its way back, written in its header, restores the worker frame exactly and drops the media read; applying it again restores its own text of both exactly, both run by a role that is no superuser (AL-2671 R38a replaces the frame later and AL-2671 R68 the media read, so each is held to this file's text)", async () => {
        const text = migrationText();
        const lines = text.split("\n");
        const start = lines.indexOf("--   BEGIN;");

        const end = lines.findIndex((line) =>
          line.startsWith("--   SELECT pg_notify"),
        );

        expect(start).toBeGreaterThan(0);
        expect(end).toBeGreaterThan(start);

        const down = lines
          .slice(start + 1, end)
          .map((line) => line.replace(/^-- {3}/, "").replace(/^--$/, ""))
          .filter((line) => line !== "COMMIT;")
          .join("\n");

        const migrated = {
          media: await read(FUNCTION_METADATA, [MEDIA_READ]),
          frame: await read(FUNCTION_METADATA, [WORKER_FRAME]),
        };

        const previous = readText(
          /CREATE FUNCTION public\.read_public_worker_frame[\s\S]*?\n\$\$;/.exec(
            readFileSync(migration("_wp7_4e_1_public_frames"), "utf-8"),
          )?.[0],
        );

        const effective = () =>
          read<{ name: string; superuser: boolean }>(
            `select current_user as name,
                    (select r.rolsuper from pg_catalog.pg_roles as r
                      where r.rolname = current_user) as superuser`,
          );

        await db.query("savepoint again");

        try {
          const [session] = await read<{ name: string; superuser: boolean }>(
            `select current_user as name, r.rolsuper as superuser from pg_catalog.pg_roles as r
              where r.rolname = session_user`,
          );

          let migrator = readRequiredRow(session).name;

          if (readRequiredRow(session).superuser) {
            migrator = `al2680_4f_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
            await db.query(
              `create role ${migrator} nosuperuser nologin in role postgres`,
            );
            await db.query(`set local role ${migrator}`);
          }

          await expect(effective()).resolves.toEqual([
            { name: migrator, superuser: false },
          ]);
          await db.query(down);
          await expect(read(FUNCTION_METADATA, [MEDIA_READ])).resolves.toEqual(
            [],
          );

          const restored = await read<{ source: string; result: string }>(
            FUNCTION_METADATA,
            [WORKER_FRAME],
          );

          const source: unknown = expect.any(String);
          expect(restored).toEqual([
            {
              ...migrated.frame[0],
              result:
                "TABLE(worker_id uuid, name text, tagline text, story text, updates jsonb)",
              source,
            },
          ]);

          const original = readRequiredRow(
            (
              await read<{ source: string }>("select md5($1) as source", [
                /AS \$\$([\s\S]*)\$\$;$/.exec(previous)?.[1],
              ])
            )[0],
          ).source;

          expect(readRequiredRow(restored[0]).source).toBe(original);

          await expect(effective()).resolves.toEqual([
            { name: migrator, superuser: false },
          ]);
          await db.query(
            text
              .replace(/^BEGIN;$/m, "")
              .replace(/^COMMIT;$/m, "")
              .replace(/^SELECT pg_notify\('pgrst', 'reload schema'\);$/m, ""),
          );

          const own = async (body: RegExp) =>
            readRequiredRow(
              (
                await read<{ source: string }>("select md5($1) as source", [
                  readText(body.exec(text)?.[1]),
                ])
              )[0],
            ).source;

          await expect(read(FUNCTION_METADATA, [MEDIA_READ])).resolves.toEqual([
            {
              ...migrated.media[0],
              source: await own(
                /^CREATE FUNCTION public\.admit_public_media[\s\S]*?AS \$\$([\s\S]*?)\$\$;/m,
              ),
            },
          ]);
          await expect(
            read(FUNCTION_METADATA, [WORKER_FRAME]),
          ).resolves.toEqual([
            {
              ...migrated.frame[0],
              source: await own(
                /^CREATE FUNCTION public\.read_public_worker_frame[\s\S]*?AS \$\$([\s\S]*?)\$\$;/m,
              ),
            },
          ]);
          await expect(admitted(id.hosts.a, assets.photo)).resolves.toEqual([
            id.TA,
          ]);
        } finally {
          await db.query("rollback to savepoint again");
        }
      });
    });
  },
);
