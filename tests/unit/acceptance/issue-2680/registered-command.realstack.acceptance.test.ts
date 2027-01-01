import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { DEFERRED_ACTIONS } from "../../../../packages/api/src/workflows/deferred-actions";
import { readColumn, readRow, readText } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  fixtureIds,
  fixtureSql,
  keepAs,
  lit,
  who,
} from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "Only registered publication can advance a live page",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = fixtureIds();
    const run = keepAs(db, id);
    const author = who(id, "UST", "mST", "TA");
    const other = who(id, "UBS", "mBS", "TB");
    const site = randomUUID();
    const page = randomUUID();
    const saved = "2026-12-01T00:00:00.000Z";

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
      await db.query(
        "insert into public.sites (id, tenant_id, name, status) values ($1,$2,'News','active')",
        [site, id.TA],
      );
    });

    beforeEach(async () => {
      await db.query("savepoint scenario");
    });

    afterEach(async () => {
      await db.query("rollback to scenario");
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    async function request(head: string | null = null) {
      const version = randomUUID();
      const key = randomUUID();

      const answer = await run(
        "authenticated",
        author,
        `select public.request_site_publish(
        ${lit(id.TA)}, ${lit(site)}, ${lit(page)}, ${lit(version)}, 'news',
        'standard', null, null, '{}','{}', null, null, 'listed', 'en',
        p_page_version_updated_at => ${lit(saved)},
        p_request_key => ${lit(key)}, p_request_fingerprint => repeat('a',64),
        p_expected_page_release_id => ${lit(head)}) as receipt`,
      );

      expect(answer.code, answer.message).toBeNull();
      const receipt = readColumn(answer.rows[0], "receipt");

      return {
        intent: readText(readColumn(receipt, "intent_id")),
        version,
        key,
      };
    }

    type Command = Awaited<ReturnType<typeof request>>;

    function fulfil({ intent, version }: Command, tenant?: string) {
      const routine = tenant
        ? `tenant_guard.fulfil_site_publish(${lit(tenant)},`
        : "public.fulfil_site_publish(";

      return `select ${routine}
        ${lit(intent)}, ${lit(page)}, ${lit(version)}, 'news', '{"title":"News"}',
        '{}','{}','{}', null, null, null, repeat('b',64),
        p_page_version_updated_at => ${lit(saved)}) as receipt`;
    }

    const deliver = (command: Command) =>
      run("service_role", {}, fulfil(command));

    async function publish(head: string | null = null) {
      const command = await request(head);
      const answer = await deliver(command);
      expect(answer.code, answer.message).toBeNull();
      const receipt = readColumn(answer.rows[0], "receipt");

      return {
        command,
        release: readText(readColumn(receipt, "page_release_id")),
      };
    }

    async function live() {
      const result = await db.query(
        `select h.release_id, h.head_revision, h.status, r.body, r.doc_version_id,
        (select count(*)::int from public.site_releases where site_id=$1) as releases,
        (select count(*)::int from public.publish_intents where site_id=$1 and status='fulfilled') as receipts,
        (select count(*)::int from public.audit_logs where resource_id=$1::text and action='site_release.published') as audits
       from public.site_release_heads h join public.site_releases r on r.id=h.release_id
       where h.site_id=$1 and h.doc_id=$2`,
        [site, page],
      );

      expect(result.rows).toHaveLength(1);

      return readRow(result.rows[0]);
    }

    it.each(["cms_runtime", "authenticated"])(
      "gives %s no direct write, column grant or alternative release command",
      async (role) => {
        expect(DEFERRED_ACTIONS).toContainEqual({
          name: "site-publish",
          class: "proves_assignment",
          functions: ["tenant_guard.fulfil_site_publish"],
        });

        const actor = role === "authenticated" ? author : {};

        for (const table of [
          "site_releases",
          "site_release_heads",
          "publish_intents",
        ]) {
          const grants = await db.query(
            `select has_table_privilege($1::name,$2::text,'insert,update,delete,truncate') or
         has_any_column_privilege($1::name,$2::text,'insert,update') as writes`,
            [role, `public.${table}`],
          );

          expect(grants.rows).toEqual([{ writes: false }]);

          for (const command of [
            `insert into public.${table} default values`,
            `update public.${table} set tenant_id=tenant_id`,
            `delete from public.${table}`,
          ]) {
            await expect(run(role, actor, command)).resolves.toMatchObject({
              code: "42501",
            });
          }
        }

        const command = await request();

        for (const statement of [fulfil(command), fulfil(command, id.TA)]) {
          await expect(run(role, actor, statement)).resolves.toMatchObject({
            code: "42501",
          });
        }

        const routines = await db.query(
          `select n.nspname||'.'||p.proname as routine from pg_proc p
        join pg_namespace n on n.oid=p.pronamespace
        where has_function_privilege($1::name,p.oid,'execute')
          and p.prokind='f'
          and p.prosrc ~* '(fulfil_site_publish|(insert[[:space:]]+into|update|delete[[:space:]]+from)[[:space:]]+(public[.])?(site_releases|site_release_heads|publish_intents))'
        order by 1`,
          [role],
        );

        expect(routines.rows).toEqual(
          role === "authenticated"
            ? [
                { routine: "tenant_guard.request_site_publish" },
                { routine: "tenant_guard.withdraw_site_release" },
              ]
            : [],
        );
      },
    );

    it("ignores an unknown ID, fences superseded work and replays only the original receipt", async () => {
      const first = await publish();
      const stale = await request(first.release);
      const next = await publish(first.release);
      const before = await live();

      expect(before).toMatchObject({
        release_id: next.release,
        status: "live",
        doc_version_id: next.command.version,
        releases: 2,
        receipts: 2,
        audits: 2,
      });
      await expect(
        deliver({ ...stale, intent: randomUUID() }),
      ).resolves.toMatchObject({ code: "P0002" });
      await expect(deliver(stale)).resolves.toMatchObject({
        code: "40001",
        message: "Page head changed while publishing",
      });
      await expect(deliver(first.command)).resolves.toMatchObject({
        code: null,
        rows: [
          {
            receipt: {
              already_fulfilled: true,
              page_release_id: first.release,
            },
          },
        ],
      });
      await expect(live()).resolves.toEqual(before);
    });

    it("keeps the last live page on wrong scope, expiry and revocation before delivery", async () => {
      const first = await publish();
      const before = await live();
      const expired = await request(first.release);
      const revoked = await request(first.release);

      await expect(
        run("service_role", {}, fulfil(expired, id.TB)),
      ).resolves.toMatchObject({
        code: "P0002",
        message: "Publish intent not found",
      });

      await expect(
        run(
          "authenticated",
          other,
          `select public.read_site_publish_result(${lit(id.TA)},${lit(site)},${lit(first.command.key)})`,
        ),
      ).resolves.toMatchObject({ code: "42501" });

      await db.query(
        "update public.publish_intents set expires_at=now()-interval '1 second' where id=$1",
        [expired.intent],
      );
      await expect(deliver(expired)).resolves.toMatchObject({
        code: "22023",
        message: "Publish intent has expired",
      });
      await db.query(
        "update authz.memberships set is_active=false,revoked_at=now() where id=$1",
        [id.mST],
      );
      await expect(deliver(revoked)).resolves.toMatchObject({
        code: "42501",
        message:
          "tenant_guard: publishing assignment is no longer live or authorized",
      });
      await expect(live()).resolves.toEqual(before);
    });
  },
);
