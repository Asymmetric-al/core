import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import type { QueryResultRow } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRequiredRow, readText } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB, migration } from "./harness";
import {
  admissionIds,
  insertRelease,
  releaseFor,
  seedAdmission,
} from "./public-admission-fixture";
import { insertSameDocumentRelease } from "./same-document-release";

import type { Seeded } from "./public-admission-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const CURRENT = "public.admit_public_media";
const FIRST_VERSION = "public.first_admit_public_media";

function firstVersionSql() {
  const text = readFileSync(migration("_wp7_4f_public_media"), "utf-8");

  const body = readText(
    /^CREATE FUNCTION public\.admit_public_media[\s\S]*?\n\$\$;$/m.exec(
      text,
    )?.[0],
  );

  return body.replace(
    `CREATE FUNCTION ${CURRENT}`,
    () => `CREATE FUNCTION ${FIRST_VERSION}`,
  );
}

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-14: admitting a public image costs what the image's own uses cost, whatever the size of the Site, and answers as before (real stack)",
  { timeout: 180_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = admissionIds();
    let seeded: Seeded;

    const images = {
      page: randomUUID(),
      home: randomUUID(),
      everywhere: randomUUID(),
      linkOnlyPage: randomUUID(),
      refusedPage: randomUUID(),
      withdrawnPage: randomUUID(),
      replaced: randomUUID(),
      otherSite: randomUUID(),
      foreign: randomUUID(),
      photo: randomUUID(),
      formerPhoto: randomUUID(),
      photoOfHidden: randomUUID(),
      foreignPhoto: randomUUID(),
      update: randomUUID(),
      olderUpdate: randomUUID(),
      draftUpdate: randomUUID(),
      withheldUpdate: randomUUID(),
      contained: randomUUID(),
      unused: randomUUID(),
      unknown: randomUUID(),
    };

    const hosts = [
      id.hosts.a,
      id.hosts.a3,
      id.hosts.inactive,
      id.hosts.suspended,
      id.hosts.b,
      id.hosts.ready,
      id.hosts.account,
      id.hosts.unknown,
    ];

    async function rows<T extends QueryResultRow>(
      sql: string,
      params: unknown[] = [],
    ) {
      return (await db.query<T>(sql, params)).rows;
    }

    async function within<T>(run: () => Promise<T>): Promise<T> {
      await db.query("savepoint change");

      try {
        return await run();
      } finally {
        await db.query("rollback to savepoint change");
      }
    }

    const replica = async (run: () => Promise<void>) => {
      await db.query("set local session_replication_role = replica");
      await run();
      await db.query("set local session_replication_role = origin");
    };

    const image = (asset: string, tenant: string, status = "ready") =>
      db.query(
        `insert into public.media_assets
           (id, tenant_id, status, declared_byte_size, declared_mime_type, mime_type,
            content_hash, master_key, byte_size, width, height, created_by)
         values ($1::uuid, $2, $4, 1000, 'image/png', 'image/png',
                 encode(sha256(convert_to($1::text, 'UTF8')), 'hex'), 'cms/' || $1::text,
                 1000, 10, 10, $3)`,
        [asset, tenant, id.user, status],
      );

    const pageUse = (tenant: string, asset: string, release: string) =>
      db.query(
        "insert into public.media_uses (tenant_id, asset_id, release_id, created_by) values ($1, $2, $3, $4)",
        [tenant, asset, release, id.user],
      );

    const photo = async (
      tenant: string,
      worker: string,
      asset: string,
      state = "approved",
    ) => {
      const revision = randomUUID();
      await db.query(
        `insert into public.ministry_profile_revisions
           (id, tenant_id, ministry_assignment_id, author_user_id, story, tagline,
            display_name, photo_asset_id, review_state)
         values ($1, $2, $3, $4, 'Story', 'Tagline', 'Name', $5, $6)`,
        [revision, tenant, worker, id.user, asset, state],
      );
      await db.query(
        "insert into public.media_uses (tenant_id, asset_id, profile_revision_id, created_by) values ($1, $2, $3, $4)",
        [tenant, asset, revision, id.user],
      );
    };

    const update = async (asset: string, change = "") => {
      const post = randomUUID();
      await db.query(
        `insert into public.posts
           (id, tenant_id, ministry_assignment_id, title, content, status, visibility,
            review_state, worker_withheld, created_at, updated_at)
         values ($1, $2, $3, 'Update', 'Body', 'published', 'public', 'approved', false, now(), now())`,
        [post, id.TA, id.workers.ok],
      );
      await db.query(
        `insert into public.media_uses (tenant_id, asset_id, post_id, content_version, created_by)
         select p.tenant_id, $2, p.id, p.content_version, $3 from public.posts as p where p.id = $1`,
        [post, asset, id.user],
      );

      if (change) {
        await db.query(`update public.posts set ${change} where id = $1`, [
          post,
        ]);
      }
    };

    const withdraw = (path: string) =>
      db.query(
        `update public.site_release_heads
            set status = 'withdrawn', release_id = null, withdrawal_cause = 'manual'
          where site_id = $1 and path = $2`,
        [id.sites.a, path],
      );

    const answers = async (fn: string) => {
      const found = await rows<{ host: string; asset: string; tenant: string }>(
        `select h.host, i.asset, a.tenant_id as tenant
           from unnest($1::text[]) as h(host)
          cross join unnest($2::uuid[]) as i(asset)
          cross join lateral ${fn}(h.host, i.asset) as a
          order by h.host, i.asset`,
        [hosts, Object.values(images)],
      );

      return found.map(({ host, asset, tenant }) => ({ host, asset, tenant }));
    };

    const admittedOn = async (host: string) => {
      const found = new Set(
        (await answers(CURRENT))
          .filter((row) => row.host === host)
          .map((row) => row.asset),
      );

      return Object.entries(images)
        .filter(([, asset]) => found.has(asset))
        .map(([name]) => name)
        .toSorted();
    };

    const sameAsBefore = async () => {
      const before = await answers(FIRST_VERSION);
      expect(before.length).toBeGreaterThan(0);
      await expect(answers(CURRENT)).resolves.toEqual(before);
    };

    const servabilityChecks = async (
      asset: string,
      counter = "private.site_release_servable(uuid,uuid[],uuid[],text)",
    ) => {
      const calls = async () =>
        readRequiredRow(
          (
            await rows<{ calls: number }>(
              `select coalesce(sum(pg_stat_get_xact_function_calls(p.oid)), 0)::int as calls
                 from pg_proc as p
                where p.oid = $1::regprocedure`,
              [counter],
            )
          )[0],
        ).calls;

      await db.query("set local track_functions = 'all'");
      const before = await calls();

      const admitted = await rows(`select * from ${CURRENT}($1, $2)`, [
        id.hosts.a,
        asset,
      ]);

      return { admitted: admitted.length, checks: (await calls()) - before };
    };

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      seeded = await seedAdmission(db, id);
      await db.query(firstVersionSql());

      const otherSite = await insertRelease(db, id, {
        tenant: id.TA,
        site: id.sites.a3,
        path: "/a3-page",
        kind: "page",
      });

      await insertRelease(db, id, {
        tenant: id.TB,
        site: id.sites.b,
        path: "/w-foreign",
        kind: "page",
        subject: { kind: "missionary", worker: id.workers.foreign },
      });

      await replica(async () => {
        for (const [name, asset] of Object.entries(images)) {
          if (name !== "unknown") {
            await image(
              asset,
              name.startsWith("foreign") ? id.TB : id.TA,
              name === "contained" ? "contained" : "ready",
            );
          }
        }

        const page = (path: string) => releaseFor(seeded.releases, path);
        await pageUse(id.TA, images.page, page("/about-us"));
        await pageUse(id.TA, images.home, page("/"));
        await pageUse(id.TA, images.linkOnlyPage, page("/w-restricted-link"));
        await pageUse(id.TA, images.refusedPage, page("/w-dnp"));
        await pageUse(id.TA, images.withdrawnPage, page("/withdrawn"));
        await pageUse(id.TA, images.replaced, page("/a-only"));
        await pageUse(id.TA, images.contained, page("/about-us"));
        await pageUse(id.TA, images.otherSite, otherSite);
        await pageUse(id.TB, images.foreign, page("b /b-only"));

        for (const path of ["/w-dnp", "/", "/about-us", "/a-only", "/w-ok"]) {
          await pageUse(id.TA, images.everywhere, page(path));
        }

        await photo(id.TA, id.workers.ok, images.photo);
        await photo(id.TA, id.workers.ok, images.formerPhoto, "withdrawn");
        await photo(id.TA, id.workers.dnp, images.photoOfHidden);
        await photo(id.TB, id.workers.foreign, images.foreignPhoto);
        await update(images.update);
        await update(
          images.olderUpdate,
          "content_version = content_version + 1",
        );
        await update(images.draftUpdate, "status = 'draft'");
        await update(images.withheldUpdate, "worker_withheld = true");
      });
    }, 180_000);

    afterAll(async () => {
      await db.query("rollback").catch(() => undefined);
      await db.end();
    });

    it("answers as the first version for every image and name: live, draft, withdrawn, replaced, another Site's, another organization's and unknown", async () => {
      await sameAsBefore();
      await expect(admittedOn(id.hosts.a)).resolves.toEqual([
        "everywhere",
        "home",
        "linkOnlyPage",
        "page",
        "photo",
        "replaced",
        "update",
      ]);
      await expect(admittedOn(id.hosts.a3)).resolves.toEqual(["otherSite"]);
      await expect(admittedOn(id.hosts.b)).resolves.toEqual([
        "foreign",
        "foreignPhoto",
      ]);

      for (const host of [
        id.hosts.inactive,
        id.hosts.suspended,
        id.hosts.ready,
        id.hosts.account,
        id.hosts.unknown,
      ]) {
        await expect(admittedOn(host), host).resolves.toEqual([]);
      }
    });

    it("follows a publish at once: the image a new version drops is refused, the one it brings is admitted", async () => {
      await within(async () => {
        const next = await insertSameDocumentRelease(
          db,
          releaseFor(seeded.releases, "/a-only"),
        );

        await sameAsBefore();
        await expect(admittedOn(id.hosts.a)).resolves.not.toContain("replaced");
        await expect(admittedOn(id.hosts.a)).resolves.not.toContain("unused");
        await pageUse(id.TA, images.unused, next);
        await sameAsBefore();
        await expect(admittedOn(id.hosts.a)).resolves.toContain("unused");
      });
    });

    it("follows a take-down at once, for the page's own images and for the photo and updates of the worker it is about", async () => {
      await within(async () => {
        await withdraw("/about-us");
        await sameAsBefore();
        await expect(admittedOn(id.hosts.a)).resolves.not.toContain("page");
        await expect(admittedOn(id.hosts.a)).resolves.toContain("everywhere");
        await withdraw("/w-ok");
        await sameAsBefore();
        await expect(admittedOn(id.hosts.a)).resolves.toEqual([
          "everywhere",
          "home",
          "linkOnlyPage",
          "replaced",
        ]);
      });
    });

    it("follows a worker's restriction and return at once", async () => {
      await within(async () => {
        const setDoNotPublish = (value: boolean) =>
          replica(async () => {
            await db.query(
              "update public.parties set do_not_publish = $2 where id = $1",
              [id.parties.ok, value],
            );
          });

        await setDoNotPublish(true);
        await sameAsBefore();
        const restricted = await admittedOn(id.hosts.a);
        expect(restricted).not.toContain("photo");
        expect(restricted).not.toContain("update");
        expect(restricted).toContain("page");
        await setDoNotPublish(false);
        await sameAsBefore();
        await expect(admittedOn(id.hosts.a)).resolves.toEqual(
          expect.arrayContaining(["photo", "update"]),
        );
      });
    });

    it.each([
      ["the plan PostgreSQL picks", []],
      [
        "a plan that scans every release",
        ["enable_indexscan", "enable_bitmapscan", "jit"],
      ],
      [
        "a plan that scans and hashes every release",
        ["enable_indexscan", "enable_bitmapscan", "enable_nestloop", "jit"],
      ],
    ])(
      "checks only the pages that could show the image, with %s: forty more live pages add no check",
      async (_label, disabled) => {
        const cases = [
          ["page", images.page, { admitted: 1, checks: 1 }],
          ["photo", images.photo, { admitted: 1, checks: 1 }],
          ["update", images.update, { admitted: 1, checks: 1 }],
          ["withdrawn", images.withdrawnPage, { admitted: 0, checks: 0 }],
          ["unused", images.unused, { admitted: 0, checks: 0 }],
          ["foreign", images.foreign, { admitted: 0, checks: 0 }],
          ["unknown", images.unknown, { admitted: 0, checks: 0 }],
        ] as const;

        const expected = cases.map(([name, , cost]) => ({ name, ...cost }));

        const measured = async () => {
          const costs = [];

          for (const [name, asset] of cases) {
            costs.push({ name, ...(await servabilityChecks(asset)) });
          }

          return costs;
        };

        await within(async () => {
          for (const setting of disabled) {
            await db.query(`set local ${setting} = off`);
          }

          await expect(measured()).resolves.toEqual(expected);

          for (let index = 0; index < 40; index += 1) {
            await insertRelease(db, id, {
              tenant: id.TA,
              site: id.sites.a,
              path: `/more-${index}`,
              kind: "page",
              workers: [id.workers.ok],
            });
          }

          await expect(measured()).resolves.toEqual(expected);

          const counter = "private.cms_picture_decision(uuid,uuid,text,uuid)";

          await db.query(
            `insert into private.cms_media_site_uses(tenant_id,site_id,locale,asset_id,revision,continuous_from_revision,source,safety,action,actor_id,assignment_id)
            values($1,$2,'en',$3,1,0,'own','no','confirm',$4,$5)`,
            [id.TA, id.sites.a, images.page, id.user, id.assignment],
          );

          await db.query(
            `insert into private.cms_media_release_answers(tenant_id,site_id,locale,asset_id,revision,release_id)
            values($1,$2,'en',$3,1,$4)`,
            [
              id.TA,
              id.sites.a,
              images.page,
              releaseFor(seeded.releases, "/about-us"),
            ],
          );

          await expect(
            servabilityChecks(images.page, counter),
          ).resolves.toEqual({ admitted: 1, checks: 1 });

          for (const asset of [
            images.photo,
            images.update,
            images.unused,
            images.foreign,
            images.unknown,
          ]) {
            expect((await servabilityChecks(asset, counter)).checks).toBe(0);
          }

          await db.query(
            `insert into private.cms_media_site_uses(tenant_id,site_id,locale,asset_id,revision,continuous_from_revision,action,withdrawal_reason,actor_id,assignment_id)
            values($1,$2,'en',$3,2,2,'withdraw','safety',$4,$5)`,
            [id.TA, id.sites.a, images.page, id.user, id.assignment],
          );

          await expect(
            servabilityChecks(images.page, counter),
          ).resolves.toEqual({ admitted: 0, checks: 1 });
        });
      },
    );

    it.each([
      ["profile photo", images.photo],
      ["update image", images.update],
    ])(
      "finds the pages about a worker through their own index for a %s",
      async (_label, asset) => {
        await within(async () => {
          const scans = async () =>
            readRequiredRow(
              (
                await rows<{ scans: number }>(
                  "select pg_stat_get_xact_numscans('public.site_releases_missionary_idx'::regclass)::int as scans",
                )
              )[0],
            ).scans;

          await replica(async () => {
            await db.query(
              "delete from public.site_release_heads where tenant_id <> $1",
              [id.TA],
            );
            await db.query(
              "delete from public.site_releases where tenant_id <> $1",
              [id.TA],
            );
          });

          for (let index = 0; index < 200; index += 1) {
            await insertRelease(db, id, {
              tenant: id.TA,
              site: id.sites.a,
              path: `/other-${index}`,
              kind: "page",
            });
          }

          await db.query(
            "analyze public.site_releases, public.site_release_heads",
          );
          await db.query("set local enable_seqscan = off");
          const before = await scans();
          await rows(`select * from ${CURRENT}($1, $2)`, [id.hosts.a, asset]);
          await expect(scans()).resolves.toBeGreaterThan(before);
        });
      },
    );
  },
);
