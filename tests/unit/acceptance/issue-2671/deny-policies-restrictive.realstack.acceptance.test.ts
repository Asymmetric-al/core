import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  readColumn,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import { pgError } from "../issue-2680/harness";
import { fixtureSessionId } from "../shared/provider-session";

const SEEDS = {
  donation_crm_links:
    "insert into public.donation_crm_links (tenant_id) values ($1) returning id",
  follower_requests:
    "insert into public.follower_requests (tenant_id) values ($1) returning id",
  giving_reconciliation_runs:
    "insert into public.giving_reconciliation_runs (tenant_id, run_type) values ($1, 'full') returning id",
  missionary_tasks:
    "insert into public.missionary_tasks (tenant_id, title) values ($1, 'Probe') returning id",
  staged_gift_allocations: `insert into public.staged_gift_allocations (tenant_id, staged_gift_id, amount, intake_format)
     values ($1, gen_random_uuid(), 100, 'legacy_header') returning id`,
  staged_gift_audit_events: `insert into public.staged_gift_audit_events (tenant_id, staged_gift_id, action)
     values ($1, gen_random_uuid(), 'probe') returning id`,
  staged_gifts: `insert into public.staged_gifts (tenant_id, donation_id, amount, intake_format)
     values ($1, gen_random_uuid(), 100, 'legacy_header') returning id`,
  stripe_raw_events: `insert into public.stripe_raw_events (tenant_id, stripe_event_id, event_type, payload_sha256)
     values ($1, 'evt_' || replace(gen_random_uuid()::text, '-', ''), 'probe.event', repeat('0', 64)) returning id`,
} as const;

type Table = keyof typeof SEEDS;

const DENY_ONLY: { table: Table; policy: string; command: "r" | "*" }[] = [
  {
    table: "follower_requests",
    policy: "follower requests no signed-in read",
    command: "r",
  },
  {
    table: "giving_reconciliation_runs",
    policy: "phase3 giving reconciliation runs deny authenticated",
    command: "*",
  },
  {
    table: "missionary_tasks",
    policy: "missionary tasks no signed-in read",
    command: "r",
  },
  {
    table: "staged_gift_audit_events",
    policy: "phase3 staged gift audit events deny authenticated",
    command: "*",
  },
  {
    table: "stripe_raw_events",
    policy: "phase3 stripe raw events deny authenticated",
    command: "*",
  },
];

const STAFF_READ: Table[] = [
  "donation_crm_links",
  "staged_gift_allocations",
  "staged_gifts",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the deny-policy database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671: a policy named for denying signed-in callers denies them whatever permissive policy is added later, and no policy claims a denial it does not make",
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

    async function seed(table: Table, tenant = randomUUID()) {
      await db.query("set local session_replication_role = replica");

      const id = readText(
        readColumn((await db.query(SEEDS[table], [tenant])).rows[0], "id"),
      );

      await db.query("set local session_replication_role = origin");

      return id;
    }

    async function signedIn<T>(
      body: () => Promise<T>,
      who: { user: string; tenant: string; assignment: string } | null = null,
    ): Promise<{ value: T | null; code: string | null }> {
      const user = who?.user ?? randomUUID();

      const session = who
        ? await fixtureSessionId(db, "authenticated", who.user, who.tenant)
        : undefined;

      const claims = new Map([
        ["sub", user],
        ["role", "authenticated"],
      ]);

      if (session) {
        claims.set("session_id", session);
      }

      await db.query("savepoint signed_in");
      await db.query(
        "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', $2, true)",
        [
          JSON.stringify(Object.fromEntries(claims)),
          who
            ? JSON.stringify({
                "x-asym-tenant": who.tenant,
                "x-asym-assignment": who.assignment,
              })
            : "",
        ],
      );
      await db.query("set local role authenticated");

      try {
        const value = await body();
        await db.query("reset role");
        await db.query("release savepoint signed_in");

        return { value, code: null };
      } catch (error) {
        await db.query("rollback to savepoint signed_in");

        return { value: null, code: pgError(error).code ?? "?" };
      }
    }

    const signedInPolicies = (tables: Table[]) =>
      db
        .query(
          `select c.relname as table, p.polname as policy, p.polcmd::text as command,
                  p.polpermissive as permissive,
                  array(select r::regrole::text from unnest(p.polroles) as r order by 1) as roles,
                  pg_catalog.pg_get_expr(p.polqual, p.polrelid) as using,
                  pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) as check
             from pg_catalog.pg_policy as p
             join pg_catalog.pg_class as c on c.oid = p.polrelid
            where c.relnamespace = 'public'::regnamespace and c.relname = any($1::text[])
              and p.polroles @> array['authenticated'::regrole::oid]
            order by 1, 2`,
          [tables],
        )
        .then((r) => readRows(r.rows));

    it("no permissive policy in the catalog is constant false, and the five deny policies that are their table's only signed-in policy stand restrictive under their own names, roles and commands", async () => {
      const permissiveFalse = await db.query(
        `select n.nspname || '.' || c.relname as table, p.polname as policy
           from pg_catalog.pg_policy as p
           join pg_catalog.pg_class as c on c.oid = p.polrelid
           join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
          where p.polpermissive
            and coalesce(pg_catalog.pg_get_expr(p.polqual, p.polrelid), 'false') = 'false'
            and coalesce(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), 'false') = 'false'
          order by 1, 2`,
      );

      expect(permissiveFalse.rows).toEqual([]);
      await expect(
        signedInPolicies(DENY_ONLY.map((d) => d.table)),
      ).resolves.toEqual(
        DENY_ONLY.map((d) => ({
          table: d.table,
          policy: d.policy,
          command: d.command,
          permissive: false,
          roles: ["authenticated"],
          using: "false",
          check: d.command === "*" ? "false" : null,
        })),
      );
    });

    it("no Data API role holds a privilege on the five tables whose only signed-in policy denies: a grant there reaches no row", async () => {
      const held = await db.query(
        `select c.relname as table, a.privilege_type as privilege, pg_catalog.pg_get_userbyid(a.grantee) as grantee
           from pg_catalog.pg_class as c
           cross join lateral pg_catalog.aclexplode(c.relacl) as a
          where c.oid = any($1::regclass[])
            and pg_catalog.pg_get_userbyid(a.grantee) in ('anon', 'authenticated')
          order by 1, 2`,
        [DENY_ONLY.map((d) => `public.${d.table}`)],
      );

      expect(held.rows).toEqual([]);
    });

    it("the three tables staff read keep crm staff read as their one signed-in policy, with no deny that denied nothing, and signed-in callers hold no write privilege on them, by table or by column", async () => {
      await expect(signedInPolicies(STAFF_READ)).resolves.toEqual(
        STAFF_READ.map((table) => ({
          table,
          policy: "crm staff read",
          command: "r",
          permissive: true,
          roles: ["authenticated"],
          using:
            "((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.staff_read() AS staff_read))",
          check: null,
        })),
      );

      const writes = await db.query(
        `select table_name, grantee, privilege_type
           from information_schema.column_privileges
          where table_schema = 'public' and table_name = any($1::text[])
            and grantee in ('anon', 'authenticated') and privilege_type <> 'SELECT'
         union
         select c.relname, pg_catalog.pg_get_userbyid(a.grantee), a.privilege_type
           from pg_catalog.pg_class as c
           cross join lateral pg_catalog.aclexplode(c.relacl) as a
          where c.relnamespace = 'public'::regnamespace and c.relname = any($1::text[])
            and pg_catalog.pg_get_userbyid(a.grantee) in ('anon', 'authenticated')
            and a.privilege_type <> 'SELECT'`,
        [STAFF_READ],
      );

      expect(writes.rows).toEqual([]);
    });

    it.each(DENY_ONLY)(
      "$table: a permissive read policy and grant added later admit a signed-in caller to none of its rows while $policy stands",
      ({ table }) =>
        inTx(async () => {
          const id = await seed(table);
          await db.query(
            `create policy "probe admits every signed-in read" on public.${table} for select to authenticated using (true)`,
          );
          await db.query(`grant select on public.${table} to authenticated`);

          const seen = await signedIn(async () =>
            readRow(
              (
                await db.query(
                  `select count(*)::int as n from public.${table} where id = $1`,
                  [id],
                )
              ).rows[0],
            ),
          );

          expect(seen).toEqual({ value: { n: 0 }, code: null });
        }),
    );

    it.each(STAFF_READ)(
      "%s: staff of the organization read its rows through crm staff read, and a signed-in donor of it reads none",
      (table) =>
        inTx(async () => {
          const tenant = randomUUID();
          await db.query(
            "insert into public.tenants (id, name, slug) values ($1::uuid, 'Deny probe', 'deny-probe-' || $1::text)",
            [tenant],
          );
          const staffUser = randomUUID();
          const donorUser = randomUUID();
          const people = [staffUser, donorUser];
          await db.query(
            "insert into auth.users (id, email, email_confirmed_at) select u, u::text || '@example.test', now() from unnest($1::uuid[]) as u",
            [people],
          );
          await db.query(
            "delete from authz.memberships where user_id = any($1::uuid[])",
            [people],
          );

          const staffAssignment = readText(
            readColumn(
              (
                await db.query(
                  "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_active) values ($1, $2, 'staff', 'finance', true) returning id",
                  [staffUser, tenant],
                )
              ).rows[0],
              "id",
            ),
          );

          const donorAssignment = readText(
            readColumn(
              (
                await db.query(
                  "insert into authz.memberships (user_id, tenant_id, role, is_active) values ($1, $2, 'donor', true) returning id",
                  [donorUser, tenant],
                )
              ).rows[0],
              "id",
            ),
          );

          const id = await seed(table, tenant);

          const read = () =>
            db
              .query(`select id from public.${table} where id = $1`, [id])
              .then((r) => readRows(r.rows));

          await expect(
            signedIn(read, {
              user: staffUser,
              tenant,
              assignment: staffAssignment,
            }),
          ).resolves.toEqual({ value: [{ id }], code: null });
          await expect(
            signedIn(read, {
              user: donorUser,
              tenant,
              assignment: donorAssignment,
            }),
          ).resolves.toEqual({ value: [], code: null });
        }),
    );
  },
);
