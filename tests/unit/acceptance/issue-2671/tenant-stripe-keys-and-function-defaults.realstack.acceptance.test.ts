import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  laterWorkflowReaders,
  migrationBody,
} from "../issue-2674/harness";
import { filesFrom, undoing } from "../issue-1133/field-files";
import { pgError } from "../issue-2680/harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";

const FORWARD =
  "supabase/migrations/20270320010000_al2671_drop_tenant_stripe_keys_and_default_privs.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270320010000_al2671_drop_tenant_stripe_keys_and_default_privs.sql";

const LATER_AUDIT_ACTION_ROLLBACKS = undoing(
  filesFrom("20270357366854_al1212_claim_payment.sql"),
).map((file) => `supabase/migrations/${file}`);

const KEY_COLUMNS = [
  "stripe_publishable_key",
  "stripe_secret_key",
  "stripe_webhook_secret",
];

const NEW_FUNCTIONS = [
  { owner: "postgres", schema: "public" },
  { owner: "postgres", schema: "private" },
  { owner: "postgres", schema: "tenant_guard" },
  { owner: "tenant_guard", schema: "tenant_guard" },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the tenant key and function default database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671: an organization holds no Stripe key of its own, a new function is executable by nobody until a grant names them, and a staff receipt download has an audit action",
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

    async function attempt(sql: string, params: unknown[] = [], role?: string) {
      await db.query("savepoint attempt");

      try {
        if (role) {
          await db.query(`set local role ${role}`);
        }

        const r = await db.query(sql, params);

        if (role) {
          await db.query("reset role");
        }

        await db.query("release savepoint attempt");

        return { rows: readRows(r.rows), code: null, message: null };
      } catch (error) {
        await db.query("rollback to savepoint attempt");
        const refusal = pgError(error);

        return {
          rows: [],
          code: refusal.code ?? "?",
          message: refusal.message,
        };
      }
    }

    async function keyColumns() {
      const r = await db.query(
        `select attname::text as name, format_type(atttypid, atttypmod) as type,
                attnotnull as required, attacl::text as acl,
                pg_catalog.has_column_privilege('service_role', attrelid, attnum, 'SELECT') as service_reads,
                pg_catalog.has_column_privilege('authenticated', attrelid, attnum, 'SELECT') as signed_in_reads,
                pg_catalog.has_column_privilege('anon', attrelid, attnum, 'SELECT') as visitor_reads
           from pg_catalog.pg_attribute
          where attrelid = 'public.tenants'::regclass
            and attnum > 0 and not attisdropped and attname like 'stripe%'
          order by attname collate "C"`,
      );

      return readRows(r.rows);
    }

    async function defaults() {
      const r = await db.query(
        `select defaclrole::regrole::text as role, defaclnamespace::int as schema,
                defaclobjtype::text as kind, defaclacl::text as acl
           from pg_catalog.pg_default_acl
          order by 1, 2, 3`,
      );

      return readRows(r.rows);
    }

    async function exportAudit() {
      const r = await db.query(
        `select pg_catalog.pg_get_functiondef(p.oid) as body, p.proowner::regrole::text as owner,
                p.proacl::text as acl
           from pg_catalog.pg_proc as p
          where p.oid = 'tenant_guard.record_export_audit(uuid,uuid,uuid,text,text,text,jsonb,text,text)'::regprocedure`,
      );

      return readRow(r.rows[0]);
    }

    async function addTenant(values: Record<string, string> = {}) {
      const id = randomUUID();
      const columns = Object.keys(values);
      await db.query(
        `insert into public.tenants (id, name, slug${columns.map((c) => `, ${c}`).join("")})
         values ($1::uuid, 'Key probe', 'key-probe-' || $1::text${columns.map((_, i) => `, $${i + 2}`).join("")})`,
        [id, ...Object.values(values)],
      );

      return id;
    }

    it("keeps no Stripe column on public.tenants", async () => {
      await expect(keyColumns()).resolves.toEqual([]);
    });

    it.each([
      ...KEY_COLUMNS.map((column) => ({ column, value: "key-probe-value" })),
      { column: "stripe_secret_key", value: "" },
    ])(
      "the migration refuses, and keeps the value, while one organization of two holds $column = '$value'",
      ({ column, value }) =>
        inTx(async () => {
          await db.query(migrationBody(ROLLBACK));
          await addTenant();
          const holder = await addTenant({ [column]: value });

          const refusal = await attempt(migrationBody(FORWARD));

          expect(refusal.code).toBe("55000");
          expect(refusal.message).toBe(
            "1 organization(s) still hold a Stripe key in public.tenants; nothing was dropped.",
          );
          await expect(
            db.query(
              `select ${column} as kept from public.tenants where id = $1`,
              [holder],
            ),
          ).resolves.toMatchObject({ rows: [{ kept: value }] });
        }),
    );

    it("the migration drops the three columns while every organization's are null, and leaves its other values", () =>
      inTx(async () => {
        await db.query(migrationBody(ROLLBACK));
        const id = await addTenant({ billing_email: "billing@example.test" });

        await db.query(migrationBody(FORWARD));

        await expect(keyColumns()).resolves.toEqual([]);
        await expect(
          db.query("select billing_email from public.tenants where id = $1", [
            id,
          ]),
        ).resolves.toMatchObject({
          rows: [{ billing_email: "billing@example.test" }],
        });
      }));

    it("the rollback restores three nullable text columns only the service role reads, Postgres's own function defaults and the export audit command, and applying again leads back here", () =>
      inTx(async () => {
        for (const later of LATER_AUDIT_ACTION_ROLLBACKS) {
          await db.query(migrationBody(later));
        }

        const newest = await exportAudit();
        await db.query(laterWorkflowReaders.back);

        const migrated = {
          defaults: await defaults(),
          audit: await exportAudit(),
        };

        await db.query(migrationBody(ROLLBACK));

        await expect(keyColumns()).resolves.toEqual(
          KEY_COLUMNS.map((name) => ({
            name,
            type: "text",
            required: false,
            acl: null,
            service_reads: true,
            signed_in_reads: false,
            visitor_reads: false,
          })),
        );
        const rolledBack = await defaults();
        expect(rolledBack).toEqual(
          migrated.defaults.filter(({ schema }) => schema !== 0),
        );
        expect(migrated.defaults.filter(({ schema }) => schema === 0)).toEqual(
          ["postgres", "tenant_guard"].map((role) => ({
            role,
            schema: 0,
            kind: "f",
            acl: `{${role}=X/${role}}`,
          })),
        );
        const before = await exportAudit();
        expect(before.owner).toBe("tenant_guard");
        expect(before.acl).toBe(migrated.audit.acl);
        expect(readText(migrated.audit.body)).not.toBe(before.body);
        expect(
          readText(migrated.audit.body)
            .split("\n")
            .filter(
              (line) => !readText(before.body).split("\n").includes(line),
            ),
        ).toEqual([
          "    WHEN 'receipt_file_downloaded' THEN 'admin.gifts.manage'",
        ]);

        await db.query(migrationBody(FORWARD));

        await expect(keyColumns()).resolves.toEqual([]);
        await expect(defaults()).resolves.toEqual(migrated.defaults);
        await expect(exportAudit()).resolves.toEqual(migrated.audit);

        await db.query(laterWorkflowReaders.forward);
        await expect(exportAudit()).resolves.toEqual(newest);
      }));

    it.each(NEW_FUNCTIONS)(
      "a function $owner creates in $schema runs for no request role until a grant names it",
      ({ owner, schema }) =>
        inTx(async () => {
          const fn = `${schema}.al2671_new_function()`;
          const call = `select ${fn} as answer`;
          await db.query(
            `grant create on schema ${schema} to ${owner};
             grant usage on schema ${schema} to anon, authenticated;
             set local role ${owner};
             create function ${fn} returns integer language sql as 'select 1';
             reset role;`,
          );

          const acl = await db.query(
            `select coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))::text as acl,
                    pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as open
               from pg_catalog.pg_proc as p where p.oid = $1::regprocedure`,
            [fn],
          );

          const { acl: entries, open } = readRow(acl.rows[0]);
          expect(open).toBe(false);
          expect(readText(entries)).not.toMatch(/[{,]=X/);

          for (const role of ["anon", "authenticated"]) {
            expect((await attempt(call, [], role)).code, role).toBe("42501");
          }

          await db.query(
            `set local role ${owner};
             grant execute on function ${fn} to authenticated;
             reset role;`,
          );

          await expect(attempt(call, [], "authenticated")).resolves.toEqual({
            rows: [{ answer: 1 }],
            code: null,
            message: null,
          });
          expect((await attempt(call, [], "anon")).code).toBe("42501");
        }),
    );

    it("a role that may only switch to tenant_guard, as postgres holds it on a hosted project, can apply the tenant_guard default the way the migration does", () =>
      inTx(async () => {
        await db.query(migrationBody(ROLLBACK));
        await db.query(
          `create role al2671_hosted_owner nosuperuser;
           grant tenant_guard to al2671_hosted_owner with inherit false, set true;`,
        );

        const named = await attempt(
          "alter default privileges for role tenant_guard revoke execute on functions from public",
          [],
          "al2671_hosted_owner",
        );

        expect(named.code).toBe("42501");

        const asGuard =
          /^SET LOCAL ROLE tenant_guard;$[\s\S]*?^RESET ROLE;$/m.exec(
            migrationBody(FORWARD),
          );

        await db.query("grant create on schema tenant_guard to tenant_guard");
        await db.query(
          `set local session authorization al2671_hosted_owner;
           ${asGuard?.[0] ?? ""}
           reset session authorization;`,
        );
        await expect(defaults()).resolves.toContainEqual({
          role: "tenant_guard",
          schema: 0,
          kind: "f",
          acl: "{tenant_guard=X/tenant_guard}",
        });
      }));

    it("the export audit command records a receipt download for the staff member's own live assignment, and refuses a donor, another person and an unknown action", () =>
      inTx(async () => {
        const tenant = await addTenant();
        const people = { staff: randomUUID(), donor: randomUUID() };
        await db.query("set local session_replication_role = replica");
        await db.query(
          "insert into auth.users (id, email) select id, id::text || '@example.test' from unnest($1::uuid[]) as id",
          [Object.values(people)],
        );

        const live = await db.query(
          `insert into authz.memberships (user_id, tenant_id, role, staff_role)
           values ($1, $3, 'staff', 'finance'), ($2, $3, 'donor', null)
           returning id, role::text as role`,
          [people.staff, people.donor, tenant],
        );

        await db.query("set local session_replication_role = origin");

        const assignments = Object.fromEntries(
          readRows(live.rows).map((r) => [readText(r.role), readText(r.id)]),
        );

        const receipt = randomUUID();

        const record = (
          assignment: string | undefined,
          user: string,
          action: string,
        ) =>
          attempt(
            "select public.record_export_audit($1::uuid, $2::uuid, $3, 'receipt_file', $4, $5::jsonb, null, null) as id",
            [assignment, user, action, receipt, { factsVersion: 1 }],
            "service_role",
          );

        const ACTION = "receipt_file_downloaded";
        const ok = await record(assignments.staff, people.staff, ACTION);
        expect(ok.message).toBeNull();
        expect(
          (await record(assignments.donor, people.donor, ACTION)).code,
        ).toBe("42501");
        expect(
          (await record(assignments.staff, people.donor, ACTION)).code,
        ).toBe("42501");
        expect(
          (
            await record(
              assignments.staff,
              people.staff,
              "receipt_file_deleted",
            )
          ).code,
        ).toBe("22023");

        const rows = await db.query(
          `select id, tenant_id, user_id, action, resource_type, resource_id, details
             from public.audit_logs where tenant_id = $1`,
          [tenant],
        );

        expect(rows.rows).toEqual([
          {
            id: ok.rows[0]?.id,
            tenant_id: tenant,
            user_id: people.staff,
            action: ACTION,
            resource_type: "receipt_file",
            resource_id: receipt,
            details: { factsVersion: 1 },
          },
        ]);
      }));
  },
);
