import { confirmPicture, removePictureEvidence } from "./picture-fixture";
import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import { claimSql } from "../issue-2676/site-fixture";
import { fixtureSessionId } from "../shared/provider-session";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { Client } from "pg";
import { describe, expect, it, test } from "vitest";

import {
  pgError,
  ADMIN_URL,
  IN_MIGRATE_JOB,
  backendPid,
  waitsOn,
} from "./harness";
import {
  readColumn,
  readOptionalColumn,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

type RaceFixture = {
  tenant: string;
  site: string;
  publisher: string;
  devAssignment: string;
  financeAssignment: string;
  admin: string;
  adminAssignment: string;
  party: string;
  worker: string;
};

async function settle(promise: Promise<unknown>) {
  try {
    await promise;

    return { ok: true, code: null, message: "" };
  } catch (error) {
    const err = pgError(error);

    return {
      ok: false,
      code: err.code ?? null,
      message: err.message ?? "",
      hint: err.hint,
    };
  }
}

async function beginAsUser(
  client: Client,
  user: string,
  tenant: string,
  assignment: string,
) {
  await client.query("begin");
  const sessionId = await fixtureSessionId(client, "authenticated", user);
  await client.query("set local role authenticated;");
  await client.query(
    `select set_config('request.jwt.claims', $1, true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('request.headers', $2, true);`,
    [
      JSON.stringify({
        session_id: sessionId,
        sub: user,
        role: "authenticated",
      }),
      JSON.stringify({
        "x-asym-tenant": tenant,
        "x-asym-assignment": assignment,
      }),
    ],
  );
}

async function beginAsService(client: Client) {
  await client.query("begin; set local role service_role;");
}

async function requestIntent(
  client: Client,
  f: RaceFixture,
  opts: {
    pageDoc?: string | null;
    pageVersion?: string | null;
    pageSlug?: string | null;
    subjectKind?: string | null;
    missionary?: string | null;
    navDoc?: string | null;
    navUpdatedAt?: string | null;
    reach?: string;
    branchDigest?: string;
  },
): Promise<string> {
  await beginAsUser(client, f.publisher, f.tenant, f.devAssignment);

  const res = await client.query(
    `select public.request_site_publish(
       $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text,
       $6::text, $7::uuid, null::uuid, '{}'::uuid[], '{}'::uuid[],
       $8::uuid, $9::timestamptz, $10::text, 'en', p_page_body=>$11::jsonb
     ) as res`,
    [
      f.tenant,
      f.site,
      opts.pageDoc ?? null,
      opts.pageVersion ?? null,
      opts.pageSlug ?? null,
      opts.subjectKind ?? null,
      opts.missionary ?? null,
      opts.navDoc ?? null,
      opts.navUpdatedAt ?? null,
      opts.reach ?? "listed",
      opts.branchDigest
        ? JSON.stringify({ branchDigest: opts.branchDigest })
        : null,
    ],
  );

  await client.query("commit");

  return readText(readColumn(res.rows[0], "res", "intent_id"));
}

function fulfilQuery(
  client: Client,
  opts: {
    intentId: string;
    pageDoc?: string | null;
    pageVersion?: string | null;
    pageSlug?: string | null;
    pageBody?: JsonBodyObject | null;
    navDoc?: string | null;
    navUpdatedAt?: string | null;
    navBody?: JsonBodyObject | null;
    digest: string;
    pictures?: string[];
  },
) {
  return client.query(
    `select public.fulfil_site_publish(
       $1::uuid, $2::uuid, $3::uuid, $4::text, $5::jsonb,
       $10::uuid[], '{}'::uuid[], '{}'::uuid[],
       $6::uuid, $7::timestamptz, $8::jsonb, $9::text
     ) as res`,
    [
      opts.intentId,
      opts.pageDoc ?? null,
      opts.pageVersion ?? null,
      opts.pageSlug ?? null,
      opts.pageBody ? JSON.stringify(opts.pageBody) : null,
      opts.navDoc ?? null,
      opts.navUpdatedAt ?? null,
      opts.navBody ? JSON.stringify(opts.navBody) : null,
      opts.digest,
      opts.pictures ?? [],
    ],
  );
}

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 pull request 3: 2-session concurrency races (real stack)",
  () => {
    async function withFixture(
      run: (f: RaceFixture, conns: [Client, Client, Client]) => Promise<void>,
    ) {
      const admin = new Client({ connectionString: ADMIN_URL });
      const first = new Client({ connectionString: ADMIN_URL });
      const second = new Client({ connectionString: ADMIN_URL });

      const f: RaceFixture = {
        tenant: randomUUID(),
        site: randomUUID(),
        publisher: randomUUID(),
        devAssignment: randomUUID(),
        financeAssignment: randomUUID(),
        admin: randomUUID(),
        adminAssignment: randomUUID(),
        party: randomUUID(),
        worker: randomUUID(),
      };

      const users = [f.publisher, f.admin];
      await admin.connect();

      try {
        await admin.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'acc2680 pub race', 'acc2680-pub-race-' || $1::text)",
          [f.tenant],
        );
        await admin.query(
          "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'R', 'US', 'usd', 'R')",
          [f.tenant],
        );
        await admin.query(
          "insert into auth.users (id, email, email_confirmed_at) select u, 'acc2680-pr-' || u || '@example.test', now() from unnest($1::uuid[]) u",
          [users],
        );
        await admin.query(
          "delete from authz.memberships where user_id = any($1::uuid[])",
          [users],
        );
        await admin.query(
          `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active, is_tenant_admin) values
             ($1, $2, $6, 'staff', 'development', true, false),
             ($3, $2, $6, 'staff', 'finance', true, false),
             ($4, $5, $6, 'staff', 'development', true, true)`,
          [
            f.devAssignment,
            f.publisher,
            f.financeAssignment,
            f.adminAssignment,
            f.admin,
            f.tenant,
          ],
        );
        await admin.query(
          "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'Race Site', false, 'active')",
          [f.site, f.tenant],
        );
        await admin.query(
          "insert into public.parties (id, tenant_id, display_name, security_level, security_level_source) values ($1, $2, 'Race Worker', 'standard', 'manual')",
          [f.party, f.tenant],
        );
        await admin.query(
          "insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id) values ($1, $2, $3, null, $2)",
          [f.worker, f.tenant, f.party],
        );
        await first.connect();
        await second.connect();
        await run(f, [first, second, admin]);
      } finally {
        try {
          await first.end().catch(() => undefined);
          await second.end().catch(() => undefined);
          await admin.query("rollback").catch(() => undefined);

          await removePictureEvidence(admin, [f.tenant]);

          for (const sql of [
            "delete from public.audit_logs where tenant_id = $1",
            "delete from public.media_uses where tenant_id = $1",
            "delete from public.media_assets where tenant_id = $1",
            "delete from public.site_domains where tenant_id = $1",
            "delete from public.site_release_heads where tenant_id = $1",
            "delete from public.site_releases where tenant_id = $1",
            "delete from public.publish_intents where tenant_id = $1",
            "delete from public.publication_reach_defaults where tenant_id = $1",
            "delete from public.sites where tenant_id = $1",
            "delete from public.giving_target_entity_locks where tenant_id = $1",
            "delete from public.missionaries where tenant_id = $1",
            "delete from private.party_restricted where tenant_id = $1",
            "delete from public.parties where tenant_id = $1",
            "delete from authz.memberships where tenant_id = $1",
            "delete from public.profiles where tenant_id = $1",
            "delete from public.legal_entities where tenant_id = $1",
            "delete from public.tenants where id = $1",
          ]) {
            await admin.query(sql, [f.tenant]);
          }

          await admin.query(
            "delete from authz.memberships where user_id = any($1::uuid[])",
            [users],
          );
          await admin.query(
            "delete from public.profiles where id = any($1::uuid[]) or user_id = any($1::uuid[])",
            [users],
          );
          await admin.query(
            "delete from auth.users where id = any($1::uuid[])",
            [users],
          );
        } finally {
          await admin.end().catch(() => undefined);
        }
      }
    }

    async function preparePage(
      db: Client,
      f: RaceFixture,
      pageDoc: string,
      pageSlug: string,
      branchDigest?: string,
    ) {
      const pageVersion = randomUUID();
      const page = { pageDoc, pageVersion, pageSlug };

      const intentId = await requestIntent(db, f, {
        ...page,
        branchDigest,
        subjectKind: "standard",
      });

      return {
        ...page,
        intentId,
        pageBody: {
          title: pageSlug,
          slug: pageSlug,
          path: `/${pageSlug}`,
          blocks: [],
        },
        digest: sha256(pageVersion),
      };
    }

    async function publishPage(db: Client, f: RaceFixture, slug: string) {
      const page = await preparePage(db, f, randomUUID(), slug);
      await beginAsService(db);
      await fulfilQuery(db, page);
      await db.query("commit");

      return page.pageDoc;
    }

    async function reviewBranch(
      db: Client,
      f: RaceFixture,
      page: string,
      path: string,
      offset = 0,
    ) {
      await beginAsUser(db, f.publisher, f.tenant, f.devAssignment);

      const { rows } = await db.query(
        "select public.review_site_page_branch($1,$2,$3,$4,'',$5) as review",
        [f.tenant, f.site, page, path, offset],
      );

      await db.query("commit");

      return readColumn(rows[0], "review");
    }

    it("gives the last open confirmation of an organization to one of two people who publish at the same time", async () => {
      await withFixture(async (f, [first, second, admin]) => {
        const limit = budgetLimit("publish.openConfirmations");

        await admin.query(
          `insert into public.publish_intents
            (tenant_id, site_id, requested_by, assignment_id, resolved_reach, page_doc_id, page_version_id,
             page_path, subject_kind, expected_page_head_revision, expires_at)
           select $1, $2, $3, $4, 'listed', gen_random_uuid(), gen_random_uuid(), '/open-' || n, 'standard', 0,
                  now() + interval '5 minutes'
             from generate_series(1, $5::int) n`,
          [f.tenant, f.site, f.publisher, f.devAssignment, limit - 1],
        );

        const ask = (client: Client, slug: string) =>
          client.query(
            `select public.request_site_publish($1, $2, $3, $4, $5, 'standard', null, null, '{}', '{}',
              null, null, 'listed', 'en')`,
            [f.tenant, f.site, randomUUID(), randomUUID(), slug],
          );

        const firstPid = await backendPid(first);
        const secondPid = await backendPid(second);
        await beginAsUser(first, f.publisher, f.tenant, f.devAssignment);
        await beginAsUser(second, f.admin, f.tenant, f.adminAssignment);

        const actor = async (client: Client) =>
          readColumn(
            (await client.query("select auth.uid() as actor")).rows[0],
            "actor",
          );

        expect([await actor(first), await actor(second)]).toEqual([
          f.publisher,
          f.admin,
        ]);

        await ask(first, "one");
        const pending = settle(ask(second, "two"));
        await waitsOn(admin, secondPid, firstPid);
        await first.query("commit");

        await expect(pending).resolves.toMatchObject({
          ok: false,
          code: "55006",
          hint: "too_many_open_confirmations",
        });
        await second.query("rollback");

        const { rows } = await admin.query(
          "select count(*)::int as open from public.publish_intents where tenant_id = $1",
          [f.tenant],
        );

        expect(rows).toEqual([{ open: limit }]);
      });
    });

    it("shows a visitor only the complete old or new branch, preserves a published menu link and rejects an overlapping move", async () => {
      await withFixture(async (f, [writer, reader, admin]) => {
        const host = `branch-${randomUUID()}.example.test`;
        await admin.query(claimSql({ host, site: f.site, tenant: f.tenant }));
        const root = await publishPage(admin, f, "about");
        const child = await publishPage(admin, f, "about/team");
        await publishPage(admin, f, "about/team/end");
        const navDoc = randomUUID();
        const navUpdatedAt = "2026-12-01T00:00:00.000Z";
        const nav = { navDoc, navUpdatedAt };
        const intentId = await requestIntent(admin, f, nav);

        await beginAsService(admin);
        await fulfilQuery(admin, {
          ...nav,
          intentId,
          navBody: { items: [{ label: "Team", href: "/about/team" }] },
          digest: sha256(navDoc),
        });
        await admin.query("commit");

        const move = await preparePage(
          admin,
          f,
          root,
          "work",
          readText(
            readColumn(await reviewBranch(admin, f, root, "/work"), "digest"),
          ),
        );

        const race = await preparePage(
          admin,
          f,
          child,
          "about/staff",
          readText(
            readColumn(
              await reviewBranch(admin, f, child, "/about/staff"),
              "digest",
            ),
          ),
        );

        const old = ["/about", "/about/team", "/about/team/end"];
        const current = old.map((path) => path.replace("/about", "/work"));

        async function visit() {
          await reader.query("begin;set local role anon");

          const { rows } = await reader.query<{ path: string }>(
            "select path from unnest($2::text[]) as paths(path) cross join lateral public.admit_public_request_v2($1,path) as a where a.release_id is not null order by path",
            [host, [...old, ...current, "/about/staff", "/about/staff/end"]],
          );

          await reader.query("commit");

          return rows.map((row) => row.path);
        }

        const writerPid = await backendPid(writer);
        const contenderPid = await backendPid(admin);
        await beginAsService(writer);
        await fulfilQuery(writer, move);
        await expect(visit()).resolves.toEqual(old);
        await beginAsService(admin);
        const pending = settle(fulfilQuery(admin, race));
        await waitsOn(reader, contenderPid, writerPid);
        await writer.query("commit");
        await expect(pending).resolves.toMatchObject({
          ok: false,
          code: "40001",
        });
        await admin.query("rollback");
        await expect(visit()).resolves.toEqual(current);

        const menu = await admin.query(
          "select body#>>'{items,0,href}' href from public.site_releases where doc_id=$1",
          [navDoc],
        );

        await reader.query("begin;set local role anon");

        const followed = await reader.query(
          "select path from public.read_public_old_address($1,$2)",
          [host, readText(readColumn(menu.rows[0], "href"))],
        );

        await reader.query("commit");
        expect(followed.rows).toEqual([{ path: "/work/team" }]);
      });
    }, 30_000);

    it("gives a second publisher a retry after five seconds behind the website lock", async () => {
      await withFixture(async (f, [writer, second, admin]) => {
        const request = await preparePage(admin, f, randomUUID(), "next");
        await writer.query("begin");

        await writer.query(
          "select pg_advisory_xact_lock(hashtextextended('site_publish:' || $1,0))",
          [f.site],
        );

        await beginAsService(second);
        const start = performance.now();
        await expect(
          settle(fulfilQuery(second, request)),
        ).resolves.toMatchObject({ code: "55P03" });
        expect(performance.now() - start).toBeGreaterThanOrEqual(4900);
        await second.query("rollback");
        await writer.query("commit");
        await beginAsService(second);
        await fulfilQuery(second, request);
        await second.query("commit");
      });
    }, 20_000);

    async function seedChildren(db: Client, f: RaceFixture, count: number) {
      const asset = randomUUID();

      await db.query(
        `insert into public.media_assets
          (id,tenant_id,status,declared_byte_size,declared_mime_type,mime_type,content_hash,master_key,byte_size,width,height,created_by)
          values ($1,$2,'ready',1000,'image/webp','image/webp',$3,$4,1000,10,10,$5)`,
        [asset, f.tenant, sha256(asset), `cms/${asset}`, f.publisher],
      );

      await beginAsUser(db, f.publisher, f.tenant, f.devAssignment);
      await db.query(confirmPicture(f.tenant, f.site, asset));
      await db.query("commit");

      await db.query(
        `with intents as (
        insert into public.publish_intents
         (tenant_id,site_id,requested_by,assignment_id,resolved_reach,locale,page_doc_id,page_version_id,page_path,
          expected_page_head_revision,subject_kind,status,expires_at,fulfilled_at,fulfil_digest)
        select $1,$2,$3,$4,'listed','en',gen_random_uuid(),gen_random_uuid(),'/about/page-'||n,
               0,'standard','fulfilled',now()+interval '5 minutes',now(),repeat('a',64)
        from generate_series(1,$5::int) n returning *
      ), releases as (
        insert into public.site_releases
         (tenant_id,site_id,intent_id,doc_kind,doc_id,doc_version_id,doc_updated_at,locale,path,subject_kind,
          referenced_worker_ids,referenced_fund_ids,reach,content_digest,body,published_by,published_by_assignment_id)
        select tenant_id,site_id,id,'page',page_doc_id,page_version_id,now(),locale,page_path,subject_kind,
          '{}','{}','listed',repeat('b',64),jsonb_build_object('title','A letter','path',page_path,'blocks','[]'::jsonb),
          requested_by,assignment_id from intents returning *
      ), uses as (
        insert into public.media_uses(tenant_id,asset_id,release_id,created_by)
        select tenant_id,$6,id,published_by from releases
      )
      insert into public.site_release_heads(tenant_id,site_id,doc_kind,doc_id,locale,path,release_id,status)
        select tenant_id,site_id,doc_kind,doc_id,locale,path,id,'live' from releases`,
        [f.tenant, f.site, f.publisher, f.devAssignment, count, asset],
      );
    }

    it("a withdrawal holding the website lock stops a simultaneous picture publication", async () => {
      await withFixture(async (f, [writer, publisher, admin]) => {
        const asset = randomUUID();
        await admin.query(
          `insert into public.media_assets
          (id,tenant_id,status,declared_byte_size,declared_mime_type,mime_type,content_hash,master_key,byte_size,width,height,created_by)
          values ($1,$2,'ready',1000,'image/webp','image/webp',$3,$4,1000,10,10,$5)`,
          [asset, f.tenant, sha256(asset), `cms/${asset}`, f.publisher],
        );
        await beginAsUser(admin, f.publisher, f.tenant, f.devAssignment);
        await admin.query(confirmPicture(f.tenant, f.site, asset));
        await admin.query("commit");
        const page = await preparePage(admin, f, randomUUID(), "story");
        const publishing = await backendPid(publisher);
        const withdrawing = await backendPid(writer);
        await beginAsUser(writer, f.publisher, f.tenant, f.devAssignment);
        await writer.query(
          "select public.record_cms_picture_use($1,$2,$3,1,null,null,null,'withdraw','rights')",
          [f.tenant, f.site, asset],
        );
        await beginAsService(publisher);

        const result = settle(
          fulfilQuery(publisher, { ...page, pictures: [asset] }),
        );

        await waitsOn(admin, publishing, withdrawing);
        await writer.query("commit");
        await expect(result).resolves.toMatchObject({
          ok: false,
          hint: "picture_not_allowed",
          message: "withdrawn",
        });
        await publisher.query("rollback");
        expect(
          (
            await admin.query(
              "select id from public.site_releases where intent_id=$1",
              [page.intentId],
            )
          ).rows,
        ).toEqual([]);
      });
    }, 20_000);

    it("refuses 1,001 children without changing a single address", async () => {
      await withFixture(async (f, [writer, , admin]) => {
        const count = 1001;
        const root = await publishPage(admin, f, "about");
        await seedChildren(admin, f, count);
        const review = await reviewBranch(admin, f, root, "/work");
        expect(review).toMatchObject({ tooLarge: true, count });

        const request = await preparePage(
          admin,
          f,
          root,
          "work",
          readText(readColumn(review, "digest")),
        );

        await beginAsService(writer);

        await expect(
          settle(fulfilQuery(writer, request)),
        ).resolves.toMatchObject({
          code: "22023",
          hint: "branch_blocked",
          message:
            "This would move more than 1,000 pages at once. Move a smaller part first.",
        });
        await writer.query("rollback");

        const unchanged = await admin.query(
          "select count(*)::int as original from public.site_release_heads where site_id=$1 and path like '/about%'",
          [f.site],
        );

        expect(unchanged.rows).toEqual([{ original: count + 1 }]);
      });
    }, 30_000);

    it("tells a waiting editor that the published version changed across a two-part review", async () => {
      await withFixture(async (f, [writer, editor, admin]) => {
        const root = await publishPage(admin, f, "about");
        const child = await publishPage(admin, f, "about/team");
        await seedChildren(admin, f, 100);
        const review = await reviewBranch(admin, f, root, "/work");
        const digest = readText(readColumn(review, "digest"));
        expect(review).toMatchObject({
          count: 101,
          matches: 101,
          blockerCount: 0,
          tooLarge: false,
        });
        expect(readColumn(review, "rows")).toHaveLength(100);
        const next = await reviewBranch(admin, f, root, "/work", 100);
        expect(next).toMatchObject({ count: 101, digest });
        expect(readColumn(next, "rows")).toHaveLength(1);
        const move = await preparePage(admin, f, root, "work", digest);
        const edit = await preparePage(admin, f, child, "about/team");
        const writerPid = await backendPid(writer);
        const editorPid = await backendPid(editor);
        await beginAsService(writer);
        await fulfilQuery(writer, move);
        await beginAsService(editor);
        const pending = settle(fulfilQuery(editor, edit));
        await waitsOn(admin, editorPid, writerPid);
        await writer.query("commit");
        await expect(pending).resolves.toMatchObject({
          code: "40001",
          hint: "head_cas_conflict",
        });
        await editor.query("rollback");
        await beginAsService(editor);
        await expect(
          settle(
            fulfilQuery(editor, {
              ...edit,
              pageSlug: "work/team",
              pageBody: {
                ...edit.pageBody,
                path: "/work/team",
                slug: "work/team",
              },
            }),
          ),
        ).resolves.toMatchObject({ code: "22023", hint: "invalid_page_path" });
        await editor.query("rollback");

        const result = await admin.query(
          `select count(*)::int as heads,count(u.release_id)::int as uses,
            bool_and(r.screened_text=private.extract_release_screened_text(r.path,r.body)) as screened,
            (select count(*)::int from private.site_page_addresses where site_id=$2) as addresses
            from public.site_release_heads h join public.site_releases r on r.id=h.release_id and r.path=h.path
            left join public.media_uses u on u.release_id=r.id where r.intent_id=$1 and h.site_id=$2`,
          [move.intentId, f.site],
        );

        expect(result.rows).toEqual([
          { heads: 102, uses: 100, addresses: 204, screened: true },
        ]);
      });
    }, 30_000);

    it("atomic page + navigation set: concurrent reader sees old nav + 404 before commit, then both new after commit, never a mix", async () => {
      await withFixture(async (f, [writer, reader, admin]) => {
        const navDoc = randomUUID();
        const oldTs = "2026-12-01T00:00:00.000Z";
        const newTs = "2026-12-01T00:10:00.000Z";
        const pageDoc = randomUUID();
        const pageVer = randomUUID();

        const initIntent = await requestIntent(admin, f, {
          navDoc,
          navUpdatedAt: oldTs,
        });

        await beginAsService(admin);
        await fulfilQuery(admin, {
          intentId: initIntent,
          navDoc,
          navUpdatedAt: oldTs,
          navBody: { version: "old", items: [] },
          digest: sha256("nav-old"),
        });
        await admin.query("commit");

        const pairIntent = await requestIntent(admin, f, {
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "launch",
          subjectKind: "standard",
          navDoc,
          navUpdatedAt: newTs,
          reach: "listed",
        });

        await beginAsService(writer);
        await fulfilQuery(writer, {
          intentId: pairIntent,
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "launch",
          pageBody: { title: "Launch", blocks: [] },
          navDoc,
          navUpdatedAt: newTs,
          navBody: {
            version: "new",
            items: [{ label: "Launch", href: "/launch" }],
          },
          digest: sha256("pair-new"),
        });

        await beginAsUser(reader, f.publisher, f.tenant, f.devAssignment);

        const beforeHeads = (
          await reader.query(
            `select h.doc_kind, h.path, r.content_digest
               from public.site_release_heads h
               join public.site_releases r on r.id = h.release_id
              where h.tenant_id = $1 and h.site_id = $2 and h.status = 'live'
              order by h.doc_kind`,
            [f.tenant, f.site],
          )
        ).rows;

        await reader.query("commit");
        expect(beforeHeads).toHaveLength(1);
        expect(beforeHeads[0]).toMatchObject({
          doc_kind: "navigation",
          path: null,
          content_digest: sha256("nav-old"),
        });

        await writer.query("commit");

        await beginAsUser(reader, f.publisher, f.tenant, f.devAssignment);

        const afterHeads = (
          await reader.query(
            `select h.doc_kind, h.path, r.content_digest
               from public.site_release_heads h
               join public.site_releases r on r.id = h.release_id
              where h.tenant_id = $1 and h.site_id = $2 and h.status = 'live'
              order by h.doc_kind`,
            [f.tenant, f.site],
          )
        ).rows;

        await reader.query("commit");
        expect(afterHeads).toHaveLength(2);
        expect(afterHeads[0]).toMatchObject({
          doc_kind: "navigation",
          content_digest: sha256("pair-new"),
        });
        expect(afterHeads[1]).toMatchObject({
          doc_kind: "page",
          path: "/launch",
          content_digest: sha256("pair-new"),
        });
      });
    }, 60_000);

    it("revoked development assignment is refused at fulfil even while the publisher's finance assignment remains live", async () => {
      await withFixture(async (f, [revoker, fulfiller, admin]) => {
        const pageDoc = randomUUID();
        const pageVer = randomUUID();

        const intentId = await requestIntent(admin, f, {
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "revoked-dev",
          subjectKind: "standard",
        });

        const revokerPid = await backendPid(revoker);
        const fulfillerPid = await backendPid(fulfiller);

        await revoker.query("begin");
        await revoker.query(
          "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
          [f.devAssignment],
        );

        await beginAsService(fulfiller);

        const pendingFulfil = settle(
          fulfilQuery(fulfiller, {
            intentId,
            pageDoc,
            pageVersion: pageVer,
            pageSlug: "revoked-dev",
            pageBody: { title: "Revoked", blocks: [] },
            digest: sha256("revoked-dev"),
          }),
        );

        await waitsOn(admin, fulfillerPid, revokerPid);
        await revoker.query("commit");

        const res = await pendingFulfil;
        await fulfiller.query("rollback").catch(() => undefined);
        expect(res.ok).toBe(false);
        expect(res.code).toBe("42501");

        const financeAlive = await admin.query(
          "select is_active from authz.memberships where id = $1",
          [f.financeAssignment],
        );

        expect(readColumn(financeAlive.rows[0], "is_active")).toBe(true);
      });
    }, 60_000);

    it("refuses fulfil when tenant is suspended, Site is deactivated, or assignment loses web_studio.publish while waiting on locks", async () => {
      await withFixture(async (f, [changer, fulfiller, admin]) => {
        const cases: {
          label: string;
          slug: string;
          mutateSql: string;
          mutateArg: string;
        }[] = [
          {
            label: "suspended tenant",
            slug: "race-suspended",
            mutateSql:
              "update public.tenants set status = 'suspended' where id = $1",
            mutateArg: f.tenant,
          },
          {
            label: "inactive Site",
            slug: "race-inactive-site",
            mutateSql:
              "update public.sites set status = 'inactive' where id = $1",
            mutateArg: f.site,
          },
          {
            label: "lost web_studio.publish",
            slug: "race-lost-cap",
            mutateSql:
              "update authz.memberships set staff_role = 'member_care' where id = $1",
            mutateArg: f.devAssignment,
          },
        ];

        for (const c of cases) {
          const pageDoc = randomUUID();
          const pageVer = randomUUID();

          const intentId = await requestIntent(admin, f, {
            pageDoc,
            pageVersion: pageVer,
            pageSlug: c.slug,
            subjectKind: "standard",
          });

          const changerPid = await backendPid(changer);
          const fulfillerPid = await backendPid(fulfiller);

          await changer.query("begin");
          await changer.query(c.mutateSql, [c.mutateArg]);

          await beginAsService(fulfiller);

          const pending = settle(
            fulfilQuery(fulfiller, {
              intentId,
              pageDoc,
              pageVersion: pageVer,
              pageSlug: c.slug,
              pageBody: { title: c.label, blocks: [] },
              digest: sha256(c.slug),
            }),
          );

          await waitsOn(admin, fulfillerPid, changerPid);
          await changer.query("commit");

          const outcome = await pending;
          await fulfiller.query("rollback").catch(() => undefined);
          expect(outcome.ok, c.label).toBe(false);
          expect(outcome.code, c.label).toBe("42501");

          await admin.query(
            "update public.tenants set status = 'active' where id = $1",
            [f.tenant],
          );
          await admin.query(
            "update public.sites set status = 'active' where id = $1",
            [f.site],
          );
          await admin.query(
            "update authz.memberships set staff_role = 'development' where id = $1",
            [f.devAssignment],
          );
        }
      });
    }, 60_000);

    it("waits for a committing withdrawal before reporting its result", async () => {
      await withFixture(async (f, [writer, reader, admin]) => {
        const page = {
          pageDoc: randomUUID(),
          pageVersion: randomUUID(),
          pageSlug: "closing",
          subjectKind: "standard",
        };

        const intentId = await requestIntent(admin, f, page);
        await beginAsService(admin);

        const published = await fulfilQuery(admin, {
          ...page,
          intentId,
          pageBody: { title: "Closing", blocks: [] },
          digest: sha256("closing"),
        });

        await admin.query("commit");

        const release = readText(
          readColumn(published.rows[0], "res", "page_release_id"),
        );

        await beginAsUser(writer, f.publisher, f.tenant, f.devAssignment);
        await beginAsUser(reader, f.publisher, f.tenant, f.devAssignment);
        await writer.query(
          "select public.withdraw_site_release($1, $2, 'page', $3, 'en', 'Season ended', $4)",
          [f.tenant, f.site, page.pageDoc, release],
        );

        const readerPid = await backendPid(reader);
        const writerPid = await backendPid(writer);

        const answer = reader.query(
          "select public.read_site_publish_result($1, $2, $3, p_withdrawal => true) as result",
          [f.tenant, f.site, release],
        );

        try {
          await waitsOn(admin, readerPid, writerPid);
        } finally {
          await writer.query("commit");
        }

        expect((await answer).rows).toEqual([
          {
            result: {
              status: "withdrawn",
              withdrawnReleaseId: release,
              replaced: false,
            },
          },
        ]);
        await reader.query("commit");
      });
    });

    it("stops waiting for a stalled publication after five seconds", async () => {
      await withFixture(async (f, [writer, reader]) => {
        const requestKey = randomUUID();
        await writer.query("begin");
        await writer.query(
          "select pg_advisory_xact_lock(hashtextextended('publish_request:' || $1 || ':' || $2, 0))",
          [f.tenant, requestKey],
        );

        const released = delay(7000).then(() => writer.query("rollback"));
        await beginAsUser(reader, f.publisher, f.tenant, f.devAssignment);

        const answer = await settle(
          reader.query("select public.read_site_publish_result($1, $2, $3)", [
            f.tenant,
            f.site,
            requestKey,
          ]),
        );

        await released;
        expect(answer.code).toBe("55P03");
      });
    }, 60_000);

    it("withdrawal beats an in-flight fulfil via head CAS (40001) and leaves the head withdrawn", async () => {
      await withFixture(async (f, [withdrawer, fulfiller, admin]) => {
        const pageDoc = randomUUID();
        const v1 = randomUUID();
        const v2 = randomUUID();

        const intent1 = await requestIntent(admin, f, {
          pageDoc,
          pageVersion: v1,
          pageSlug: "cas-page",
          subjectKind: "standard",
        });

        await beginAsService(admin);
        await fulfilQuery(admin, {
          intentId: intent1,
          pageDoc,
          pageVersion: v1,
          pageSlug: "cas-page",
          pageBody: { title: "v1", blocks: [] },
          digest: sha256("cas-v1"),
        });
        await admin.query("commit");

        const intent2 = await requestIntent(admin, f, {
          pageDoc,
          pageVersion: v2,
          pageSlug: "cas-page",
          subjectKind: "standard",
        });

        const withdrawerPid = await backendPid(withdrawer);
        const fulfillerPid = await backendPid(fulfiller);

        await beginAsUser(withdrawer, f.publisher, f.tenant, f.devAssignment);

        const confirmed = await admin.query(
          "select release_id::text as release_id from public.site_release_heads where tenant_id = $1 and site_id = $2 and doc_kind = 'page' and doc_id = $3 and locale = 'en' and status = 'live'",
          [f.tenant, f.site, pageDoc],
        );

        await withdrawer.query(
          "select public.withdraw_site_release($1, $2, 'page', $3, 'en', 'Urgent takedown', $4)",
          [
            f.tenant,
            f.site,
            pageDoc,
            readOptionalColumn(confirmed.rows[0], "release_id") ?? null,
          ],
        );

        await beginAsService(fulfiller);

        const pendingFulfil = settle(
          fulfilQuery(fulfiller, {
            intentId: intent2,
            pageDoc,
            pageVersion: v2,
            pageSlug: "cas-page",
            pageBody: { title: "v2", blocks: [] },
            digest: sha256("cas-v2"),
          }),
        );

        await waitsOn(admin, fulfillerPid, withdrawerPid);
        await withdrawer.query("commit");

        const outcome = await pendingFulfil;
        await fulfiller.query("rollback").catch(() => undefined);
        expect(outcome.ok).toBe(false);
        expect(outcome.code).toBe("40001");

        const head = readRows(
          (
            await admin.query(
              "select status, release_id from public.site_release_heads where tenant_id = $1 and doc_id = $2",
              [f.tenant, pageDoc],
            )
          ).rows,
        )[0];

        expect(head).toEqual({ status: "withdrawn", release_id: null });
      });
    }, 60_000);

    it("serializes a competing repair, a second submission and an older publisher on the same source", async () => {
      await withFixture(async (f, [first, second, admin]) => {
        const page = await publishPage(admin, f, "target");
        const other = await publishPage(admin, f, "other");

        async function release(doc: string) {
          const answer = await admin.query(
            "select release_id from public.site_release_heads where doc_id=$1",
            [doc],
          );

          return readText(readColumn(answer.rows[0], "release_id"));
        }

        const destination = await release(page);
        const alternative = await release(other);
        const publish = await preparePage(admin, f, randomUUID(), "repair");
        const firstPid = await backendPid(first);
        const secondPid = await backendPid(second);
        const key = randomUUID();

        const repair = (db: Client, target: string, request: string) =>
          db.query(
            "select public.repair_site_address($1,$2,'/repair',$3,null,$4) as receipt",
            [f.tenant, f.site, target, request],
          );

        await beginAsUser(first, f.publisher, f.tenant, f.devAssignment);
        await repair(first, destination, key);
        await beginAsService(second);
        const pending = settle(fulfilQuery(second, publish));
        await waitsOn(admin, secondPid, firstPid);
        await first.query("commit");
        await expect(pending).resolves.toMatchObject({
          code: "23505",
          hint: "address_reserved",
        });
        await second.query("rollback");
        await beginAsUser(first, f.publisher, f.tenant, f.devAssignment);
        await repair(first, destination, key);
        await beginAsUser(second, f.publisher, f.tenant, f.devAssignment);
        const conflict = settle(repair(second, alternative, randomUUID()));
        await waitsOn(admin, secondPid, firstPid);
        await first.query("commit");
        await expect(conflict).resolves.toMatchObject({ code: "23505" });
        await second.query("rollback");

        const result = await admin.query(
          "select page_id from private.site_page_addresses where site_id=$1 and path='/repair'",
          [f.site],
        );

        expect(result.rows).toEqual([{ page_id: page }]);

        const audit = await admin.query(
          "select count(*)::int from public.audit_logs where tenant_id=$1 and action='site_address.repaired'",
          [f.tenant],
        );

        expect(audit.rows).toEqual([{ count: 1 }]);
      });
    }, 60_000);

    it("ends ordinary ownership when the same document is published as a worker, so it cannot go back", async () => {
      await withFixture(async (f, [writer, , admin]) => {
        const pageDoc = await publishPage(admin, f, "ordinary");
        const pageVersion = randomUUID();
        const pageSlug = "worker-page";

        const intentId = await requestIntent(admin, f, {
          pageDoc,
          pageVersion,
          pageSlug,
          subjectKind: "missionary",
          missionary: f.worker,
        });

        await beginAsService(writer);
        await fulfilQuery(writer, {
          intentId,
          pageDoc,
          pageVersion,
          pageSlug,
          pageBody: { title: "Our worker", blocks: [] },
          digest: sha256(pageVersion),
        });
        await writer.query("commit");

        const previous = await admin.query(
          "select left_at is not null as retired from private.site_page_addresses where site_id=$1 and page_id=$2",
          [f.site, pageDoc],
        );

        expect(previous.rows).toEqual([{ retired: true }]);
        const back = await preparePage(admin, f, pageDoc, "ordinary");
        await beginAsService(writer);
        await expect(settle(fulfilQuery(writer, back))).resolves.toMatchObject({
          code: "23505",
          hint: "address_reserved",
        });
        await writer.query("rollback");
      });
    }, 60_000);

    it("keeps the address of a document that is published as a worker in the same place", async () => {
      await withFixture(async (f, [writer, , admin]) => {
        const pageDoc = await publishPage(admin, f, "ordinary");

        for (const pageVersion of [randomUUID(), randomUUID()]) {
          const page = { pageDoc, pageVersion, pageSlug: "ordinary" };

          const intentId = await requestIntent(admin, f, {
            ...page,
            subjectKind: "missionary",
            missionary: f.worker,
          });

          await beginAsService(writer);
          await fulfilQuery(writer, {
            ...page,
            intentId,
            pageBody: { title: "Our worker", blocks: [] },
            digest: sha256(pageVersion),
          });
          await writer.query("commit");
        }

        const address = await admin.query(
          "select left_at is null as current from private.site_page_addresses where site_id=$1 and page_id=$2",
          [f.site, pageDoc],
        );

        expect(address.rows).toEqual([{ current: true }]);
      });
    }, 60_000);

    it("an older publisher can update a page in place, but cannot reverse a move or take another page's address", async () => {
      await withFixture(async (f, [writer, , admin]) => {
        const about = randomUUID();
        const news = randomUUID();

        async function publish(
          pageDoc: string,
          pageSlug: string,
          title: string,
        ) {
          const pageVersion = randomUUID();
          const page = { pageDoc, pageVersion, pageSlug };

          const intentId = await requestIntent(admin, f, {
            ...page,
            subjectKind: "standard",
          });

          await beginAsService(writer);

          const result = await settle(
            fulfilQuery(writer, {
              ...page,
              intentId,
              pageBody: { title, blocks: [] },
              digest: sha256(pageVersion),
            }),
          );

          await writer.query(result.ok ? "commit" : "rollback");

          return result;
        }

        await expect(publish(about, "about", "About")).resolves.toMatchObject({
          ok: true,
        });
        await expect(
          publish(about, "about-us", "About us"),
        ).resolves.toMatchObject({ ok: true });
        await expect(
          publish(about, "about-us", "About us"),
        ).resolves.toMatchObject({ ok: true });
        await expect(publish(news, "news", "News")).resolves.toMatchObject({
          ok: true,
        });

        for (const doc of [about, news]) {
          await expect(publish(doc, "about", "New")).resolves.toMatchObject({
            ok: false,
            code: "23505",
            hint: "address_reserved",
            message:
              "“/about” is an old address of the page “About us”. It can't be used again.",
          });
        }

        await expect(publish(news, "about-us", "News")).resolves.toMatchObject({
          hint: "address_reserved",
        });
        await expect(publish(about, "news", "About")).resolves.toMatchObject({
          hint: "address_reserved",
        });

        const remaining = await admin.query(
          "select path from public.site_releases where tenant_id = $1 order by path",
          [f.tenant],
        );

        expect(remaining.rows).toEqual([
          { path: "/about" },
          { path: "/about-us" },
          { path: "/about-us" },
          { path: "/news" },
        ]);
      });
    });

    it("two distinct pages racing for one path end with exactly 1 live head (23505)", async () => {
      await withFixture(async (f, [first, second, admin]) => {
        const doc1 = randomUUID();
        const ver1 = randomUUID();
        const doc2 = randomUUID();
        const ver2 = randomUUID();

        const intent1 = await requestIntent(admin, f, {
          pageDoc: doc1,
          pageVersion: ver1,
          pageSlug: "shared-slug",
          subjectKind: "standard",
        });

        const intent2 = await requestIntent(admin, f, {
          pageDoc: doc2,
          pageVersion: ver2,
          pageSlug: "shared-slug",
          subjectKind: "standard",
        });

        const firstPid = await backendPid(first);
        const secondPid = await backendPid(second);

        await beginAsService(first);
        await fulfilQuery(first, {
          intentId: intent1,
          pageDoc: doc1,
          pageVersion: ver1,
          pageSlug: "shared-slug",
          pageBody: { title: "Doc 1", blocks: [] },
          digest: sha256("doc1"),
        });

        await beginAsService(second);

        const pendingSecond = settle(
          fulfilQuery(second, {
            intentId: intent2,
            pageDoc: doc2,
            pageVersion: ver2,
            pageSlug: "shared-slug",
            pageBody: { title: "Doc 2", blocks: [] },
            digest: sha256("doc2"),
          }),
        );

        await waitsOn(admin, secondPid, firstPid);
        await first.query("commit");

        const res2 = await pendingSecond;
        await second.query("rollback").catch(() => undefined);
        expect(res2.ok).toBe(false);
        expect(res2).toMatchObject({ code: "23505", hint: "address_reserved" });

        const heads = (
          await admin.query(
            "select doc_id, status from public.site_release_heads where tenant_id = $1 and site_id = $2 and path = '/shared-slug' and status = 'live'",
            [f.tenant, f.site],
          )
        ).rows;

        expect(heads).toEqual([{ doc_id: doc1, status: "live" }]);
      });
    }, 60_000);

    it("restrict vs fulfil in both lock orders leaves zero live listed heads for a restricted worker", async () => {
      await withFixture(async (f, [s1, s2, admin]) => {
        const docA = randomUUID();
        const verA = randomUUID();

        const intentA = await requestIntent(admin, f, {
          pageDoc: docA,
          pageVersion: verA,
          pageSlug: "worker-race-a",
          subjectKind: "missionary",
          missionary: f.worker,
          reach: "listed",
        });

        const s1Pid = await backendPid(s1);
        const s2Pid = await backendPid(s2);

        await beginAsUser(s1, f.admin, f.tenant, f.adminAssignment);
        await s1.query(
          "select public.restrict_worker_publication($1, $2, 'restricted', 'Pine', null, 'Order A restriction')",
          [f.tenant, f.party],
        );

        await beginAsService(s2);

        const pendingA = settle(
          fulfilQuery(s2, {
            intentId: intentA,
            pageDoc: docA,
            pageVersion: verA,
            pageSlug: "worker-race-a",
            pageBody: { title: "Worker A", blocks: [] },
            digest: sha256("worker-race-a"),
          }),
        );

        await waitsOn(admin, s2Pid, s1Pid);
        await s1.query("commit");

        const outA = await pendingA;
        await s2.query("rollback").catch(() => undefined);
        expect(outA.ok).toBe(false);
        expect(outA.code).toBe("42501");

        await admin.query(
          "update public.parties set security_level = 'standard', security_level_source = 'manual' where id = $1",
          [f.party],
        );

        const docB = randomUUID();
        const verB = randomUUID();

        const intentB = await requestIntent(admin, f, {
          pageDoc: docB,
          pageVersion: verB,
          pageSlug: "worker-race-b",
          subjectKind: "missionary",
          missionary: f.worker,
          reach: "listed",
        });

        await beginAsService(s1);
        await fulfilQuery(s1, {
          intentId: intentB,
          pageDoc: docB,
          pageVersion: verB,
          pageSlug: "worker-race-b",
          pageBody: { title: "Worker B", blocks: [] },
          digest: sha256("worker-race-b"),
        });

        await beginAsUser(s2, f.admin, f.tenant, f.adminAssignment);

        const pendingRestrict = settle(
          s2.query(
            "select public.restrict_worker_publication($1, $2, 'restricted', 'Birch', null, 'Order B restriction')",
            [f.tenant, f.party],
          ),
        );

        await waitsOn(admin, s2Pid, s1Pid);
        await s1.query("commit");

        const outRestrict = await pendingRestrict;
        await s2.query("commit").catch(() => undefined);
        expect(outRestrict.ok, outRestrict.message).toBe(true);

        const liveCount = Number(
          readColumn(
            (
              await admin.query(
                "select count(*)::text c from public.site_release_heads where tenant_id = $1 and status = 'live'",
                [f.tenant],
              )
            ).rows[0],
            "c",
          ),
        );

        expect(liveCount).toBe(0);
      });
    }, 60_000);

    it("A3(3): caption-only mention racing worker restriction leaves zero live heads in both orders", async () => {
      await withFixture(async (f, [s1, s2, admin]) => {
        const docA = randomUUID();
        const verA = randomUUID();

        const intentA = await requestIntent(admin, f, {
          pageDoc: docA,
          pageVersion: verA,
          pageSlug: "a3-caption-race-a",
          subjectKind: "standard",
          reach: "listed",
        });

        const s1Pid = await backendPid(s1);
        const s2Pid = await backendPid(s2);

        await beginAsUser(s1, f.admin, f.tenant, f.adminAssignment);
        await s1.query(
          "select public.restrict_worker_publication($1, $2, 'restricted', 'Cedar Race', null, 'A3 order A')",
          [f.tenant, f.party],
        );

        await beginAsService(s2);

        const pendingA = settle(
          fulfilQuery(s2, {
            intentId: intentA,
            pageDoc: docA,
            pageVersion: verA,
            pageSlug: "a3-caption-race-a",
            pageBody: {
              title: "Community Story",
              blocks: [
                {
                  blockType: "media-feature",
                  mediaCaption: "Photo taken with Race Worker in the garden",
                },
              ],
            },
            digest: sha256("a3-caption-race-a"),
          }),
        );

        await waitsOn(admin, s2Pid, s1Pid);
        await s1.query("commit");

        const outA = await pendingA;
        await s2.query("rollback").catch(() => undefined);
        expect(outA.ok).toBe(false);
        expect(outA.code).toBe("42501");

        await admin.query(
          "update public.parties set security_level = 'standard', security_level_source = 'manual' where id = $1",
          [f.party],
        );

        const docB = randomUUID();
        const verB = randomUUID();

        const intentB = await requestIntent(admin, f, {
          pageDoc: docB,
          pageVersion: verB,
          pageSlug: "a3-caption-race-b",
          subjectKind: "standard",
          reach: "listed",
        });

        await beginAsService(s1);
        await fulfilQuery(s1, {
          intentId: intentB,
          pageDoc: docB,
          pageVersion: verB,
          pageSlug: "a3-caption-race-b",
          pageBody: {
            title: "Community Story B",
            blocks: [
              {
                blockType: "media-feature",
                mediaCaption: "Visited with Race Worker last spring",
              },
            ],
          },
          digest: sha256("a3-caption-race-b"),
        });

        await beginAsUser(s2, f.admin, f.tenant, f.adminAssignment);

        const pendingRestrict = settle(
          s2.query(
            "select public.restrict_worker_publication($1, $2, 'restricted', 'Birch Race', null, 'A3 order B')",
            [f.tenant, f.party],
          ),
        );

        await waitsOn(admin, s2Pid, s1Pid);
        await s1.query("commit");

        const outRestrict = await pendingRestrict;
        await s2.query("commit").catch(() => undefined);
        expect(outRestrict.ok, outRestrict.message).toBe(true);

        const heads = (
          await admin.query(
            "select status, withdrawal_cause from public.site_release_heads where tenant_id = $1 and doc_id = $2",
            [f.tenant, docB],
          )
        ).rows;

        expect(heads).toHaveLength(1);
        expect(heads[0]).toEqual({
          status: "withdrawn",
          withdrawal_cause: "worker_restriction",
        });

        const liveCount = Number(
          readColumn(
            (
              await admin.query(
                "select count(*)::text c from public.site_release_heads where tenant_id = $1 and status = 'live'",
                [f.tenant],
              )
            ).rows[0],
            "c",
          ),
        );

        expect(liveCount).toBe(0);
      });
    }, 60_000);
  },
);
