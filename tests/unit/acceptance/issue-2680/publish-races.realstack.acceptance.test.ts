import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import { fixtureSessionId } from "../shared/provider-session";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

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
  },
): Promise<string> {
  await beginAsUser(client, f.publisher, f.tenant, f.devAssignment);

  const res = await client.query(
    `select public.request_site_publish(
       $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text,
       $6::text, $7::uuid, null::uuid, '{}'::uuid[], '{}'::uuid[],
       $8::uuid, $9::timestamptz, $10::text, 'en'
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
  },
) {
  return client.query(
    `select public.fulfil_site_publish(
       $1::uuid, $2::uuid, $3::uuid, $4::text, $5::jsonb,
       '{}'::uuid[], '{}'::uuid[], '{}'::uuid[],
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

          for (const sql of [
            "delete from public.audit_logs where tenant_id = $1",
            "delete from public.media_uses where tenant_id = $1",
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
