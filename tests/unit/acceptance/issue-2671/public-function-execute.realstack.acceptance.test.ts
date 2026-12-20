import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  migrationBody,
} from "../issue-2674/harness";
import { pgError } from "../issue-2680/harness";
import { readRows, readText } from "../issue-2681/postgres-result";

const UNCALLED = [
  "public.assert_amount_columns_multiple_of_100()",
  "public.decrement_post_fire_count(uuid)",
  "public.decrement_post_like_count(uuid)",
  "public.decrement_post_prayer_count(uuid)",
  "public.increment_post_comment_count(uuid)",
  "public.increment_post_fire_count(uuid)",
  "public.increment_post_like_count(uuid)",
  "public.increment_post_prayer_count(uuid)",
];

const EXACT_GRANTEES = {
  "get_user_post_interactions(uuid,uuid[])": ["authenticated", "postgres"],
  "normalize_email(text)": ["postgres", "service_role", "tenant_guard"],
  "set_pdf_template_native_updated_at()": ["postgres"],
  "set_support_hub_updated_at()": ["postgres"],
  "set_support_workspace_updated_at()": ["postgres"],
  "set_workflow_dispatch_updated_at()": ["postgres"],
} satisfies Record<string, string[]>;

const FORWARD =
  "supabase/migrations/20270250020000_al2671_public_function_execute.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270250020000_al2671_public_function_execute.sql";

const TOUCHED = [
  ...UNCALLED,
  ...Object.keys(EXACT_GRANTEES).map((fn) => `public.${fn}`),
];

const HOSTED_GRANTEES = "PUBLIC, anon, authenticated, service_role";

const TRIGGER_TABLES = [
  {
    fn: "set_support_workspace_updated_at()",
    table: "support_contacts",
    seed: "insert into public.support_contacts (tenant_id, name, email, relationship, updated_at) values ($1, 'Probe', 'probe@example.test', 'probe', $2)",
  },
  {
    fn: "set_support_hub_updated_at()",
    table: "support_labels",
    seed: "insert into public.support_labels (tenant_id, id, name, slug, updated_at) values ($1, 'probe', 'Probe', 'probe', $2)",
  },
  {
    fn: "set_pdf_template_native_updated_at()",
    table: "pdf_template_batches",
    seed: `with template as (
             insert into public.pdf_templates (tenant_id, name, design) values ($1, 'Probe', '{}'::jsonb) returning id
           )
           insert into public.pdf_template_batches (tenant_id, template_id, updated_at) select $1, id, $2 from template`,
  },
  {
    fn: "set_workflow_dispatch_updated_at()",
    table: "workflow_notification_policies",
    seed: "insert into public.workflow_notification_policies (tenant_id, updated_at) values ($1, $2)",
  },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the function-grant database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671: no function in public is executable by PUBLIC; one nothing calls is dropped, and one with callers is executable by exactly the roles they use",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function inTx(body: () => Promise<void>) {
      await db.query("begin");

      try {
        await body();
      } finally {
        await db.query("rollback");
      }
    }

    async function as(role: string, sql: string, params: unknown[] = []) {
      await db.query("savepoint as_role");

      try {
        await db.query(`set local role ${role}`);
        const r = await db.query(sql, params);
        await db.query("reset role");
        await db.query("release savepoint as_role");

        return { rows: readRows(r.rows), code: null };
      } catch (error) {
        await db.query("rollback to savepoint as_role");

        return { rows: [], code: pgError(error).code ?? "?" };
      }
    }

    async function accessLists() {
      const r = await db.query(
        `select p.oid::regprocedure::text as fn,
                pg_catalog.pg_get_userbyid(p.proowner)::text as owner,
                array(select e::text from unnest(p.proacl) as e order by 1) as acl
           from pg_catalog.pg_proc as p
          where p.oid = any($1::regprocedure[])
          order by 1`,
        [TOUCHED],
      );

      return readRows(r.rows);
    }

    it("with the default privileges the migration chain leaves on a hosted project (a new function goes to service_role, not to anon or authenticated), the rollback returns every function it restores to the owner and access list it had before the migration, so the release fingerprint matches the pre-retirement replay", () =>
      inTx(async () => {
        await db.query(
          "alter default privileges for role postgres in schema public grant execute on functions to service_role",
        );
        await db.query(migrationBody(ROLLBACK));

        for (const fn of TOUCHED) {
          await db.query(
            `revoke all on function ${fn} from ${HOSTED_GRANTEES}, tenant_guard`,
          );
          await db.query(
            `grant execute on function ${fn} to ${HOSTED_GRANTEES}`,
          );
        }

        const before = await accessLists();
        expect(before).toHaveLength(TOUCHED.length);

        await db.query(migrationBody(FORWARD));
        await db.query(migrationBody(ROLLBACK));

        await expect(accessLists()).resolves.toEqual(before);
      }));

    it("no function in public is executable by PUBLIC, and none needs an allowlist entry to be", async () => {
      const open = await db.query(
        `select p.oid::regprocedure::text as fn
           from pg_catalog.pg_proc as p
          where p.pronamespace = 'public'::regnamespace
            and pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')
          order by 1`,
      );

      expect(open.rows).toEqual([]);
    });

    it("the eight functions no trigger, generated column, policy, function body or application code calls are dropped", async () => {
      const left = await db.query(
        "select f as fn from unnest($1::text[]) as f where pg_catalog.to_regprocedure(f) is not null order by 1",
        [UNCALLED],
      );

      expect(left.rows).toEqual([]);
    });

    it("each function with callers is executable by exactly the roles they use: the feed's interactions read by authenticated, normalize_email by service_role and tenant_guard (generated columns, commands and the consent route), and a trigger function by its owner only", async () => {
      const acl = await db.query(
        `select p.oid::regprocedure::text as fn,
                array(select distinct pg_catalog.pg_get_userbyid(a.grantee)::text
                        from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) as a
                       where a.privilege_type = 'EXECUTE'
                       order by 1) as grantees
           from pg_catalog.pg_proc as p
          where p.oid = any($1::regprocedure[])
          order by 1`,
        [Object.keys(EXACT_GRANTEES).map((fn) => `public.${fn}`)],
      );

      expect(
        Object.fromEntries(
          readRows(acl.rows).map((r) => [readText(r.fn), r.grantees]),
        ),
      ).toEqual(EXACT_GRANTEES);
    });

    it("normalize_email answers service_role and tenant_guard and refuses anon and authenticated", () =>
      inTx(async () => {
        const call =
          "select public.normalize_email(' Probe@Example.Test ') as e";

        for (const role of ["service_role", "tenant_guard"]) {
          await expect(as(role, call), role).resolves.toEqual({
            rows: [{ e: "probe@example.test" }],
            code: null,
          });
        }

        for (const role of ["anon", "authenticated"]) {
          await expect(as(role, call), role).resolves.toEqual({
            rows: [],
            code: "42501",
          });
        }
      }));

    it("a generated column that normalizes an email still evaluates when service_role inserts a row", () =>
      inTx(async () => {
        await db.query("set local session_replication_role = replica");
        await expect(
          as(
            "service_role",
            "insert into public.legacy_account_invitations (tenant_id, donor_id, email) values (gen_random_uuid(), gen_random_uuid(), ' Probe@Example.Test ') returning email_normalized",
          ),
        ).resolves.toEqual({
          rows: [{ email_normalized: "probe@example.test" }],
          code: null,
        });
      }));

    it.each(TRIGGER_TABLES)(
      "$fn still stamps updated_at when service_role, which may not execute it, updates a $table row",
      ({ table, seed }) =>
        inTx(async () => {
          const tenant = randomUUID();
          const before = "2001-01-01T00:00:00Z";
          await db.query(
            "insert into public.tenants (id, name, slug) values ($1::uuid, 'Trigger probe', 'trigger-probe-' || $1::text)",
            [tenant],
          );
          await db.query(seed, [tenant, before]);

          const updated = await as(
            "service_role",
            `update public.${table} set tenant_id = tenant_id where tenant_id = $1 returning updated_at > $2::timestamptz as stamped`,
            [tenant, before],
          );

          expect(updated).toEqual({ rows: [{ stamped: true }], code: null });
        }),
    );
  },
);
