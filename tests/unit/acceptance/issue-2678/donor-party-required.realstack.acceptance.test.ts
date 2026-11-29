import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkSql, downSql } from "./assignment-keys.helpers";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  caller,
  fixtureIds,
  fixtureSql,
  migration,
} from "./harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

async function tx<T>(db: pg.Client, fn: () => Promise<T>) {
  await db.query("begin");
  try {
    return await fn();
  } finally {
    await db.query("rollback");
  }
}

async function failure(db: pg.Client, sql: string, params: unknown[] = []) {
  await db.query("savepoint probe");
  try {
    await db.query(sql, params);
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? "?";
  } finally {
    await db.query("rollback to savepoint probe");
  }
}

function transactionBody(sql: string) {
  const start = sql.search(/^BEGIN;$/m);
  const end = sql.lastIndexOf("\nCOMMIT;");
  if (start < 0 || end < start) {
    throw new Error("SQL has no BEGIN; ... COMMIT; block");
  }
  return sql.slice(start + "BEGIN;".length, end);
}

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 r5b: public.donors.party_id is NOT NULL and the temporary fill trigger is dropped",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const id = fixtureIds();
    const queryAs = asRole(db, id);

    beforeAll(() => db.connect());
    afterAll(() => db.end());

    it("1. after r5b, donors.party_id is NOT NULL, the temporary fill trigger and its function are absent, and no role or path can commit a donor without a Party", () =>
      tx(db, async () => {
        await db.query(fixtureSql(id));

        const col = await db.query(
          "select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'donors' and column_name = 'party_id'",
        );
        expect(col.rows).toEqual([{ is_nullable: "NO" }]);

        const triggers = await db.query(
          "select tgname from pg_trigger where tgrelid = 'public.donors'::regclass and not tgisinternal order by tgname",
        );
        expect(triggers.rows.map((r) => r.tgname)).toEqual([
          "zz_wp5_assignment_key_insert",
          "zz_wp5_assignment_key_update",
        ]);

        const fn = await db.query(
          "select to_regprocedure('public.donors_fill_party_after_insert_temp()') as oid",
        );
        expect(fn.rows[0].oid).toBeNull();

        expect(
          await failure(
            db,
            "insert into public.donors (tenant_id, name, email) values ($1, 'Missing Party', $2)",
            [id.TA, `r5b-omit-${randomUUID()}@example.test`],
          ),
          "postgres insert omitting party_id",
        ).toBe("23502");

        expect(
          await failure(
            db,
            "insert into public.donors (tenant_id, party_id, name, email) values ($1, null, 'Null Party', $2)",
            [id.TA, `r5b-null-${randomUUID()}@example.test`],
          ),
          "postgres insert with explicit NULL party_id",
        ).toBe("23502");

        expect(
          await failure(
            db,
            "insert into public.donors (name, email) values ('No Tenant', $1)",
            [`r5b-notenant-${randomUUID()}@example.test`],
          ),
          "postgres insert with NULL tenant_id and NULL party_id",
        ).toBe("23502");

        expect(
          await failure(
            db,
            "update public.donors set party_id = null where id = $1",
            [id.dA],
          ),
          "postgres update clearing party_id",
        ).toBe("23502");

        expect(
          await failure(
            db,
            "update public.donors set tenant_id = null where id = $1",
            [id.dA],
          ),
          "postgres update clearing tenant_id while party_id is NOT NULL",
        ).toBe("23514");

        await db.query("savepoint replica_probe");
        try {
          await db.query("set local session_replication_role = replica");
          expect(
            await failure(
              db,
              "insert into public.donors (tenant_id, name, email) values ($1, 'Replica Missing Party', $2)",
              [id.TA, `r5b-replica-${randomUUID()}@example.test`],
            ),
            "replica-mode insert bypassing triggers still hits NOT NULL",
          ).toBe("23502");
        } finally {
          await db.query("rollback to savepoint replica_probe");
        }

        await db.query("savepoint service_probe");
        try {
          await db.query(
            "grant insert, update on table public.donors to service_role",
          );
          await db.query("set local role service_role");
          expect(
            await failure(
              db,
              "insert into public.donors (tenant_id, name, email) values ($1, 'Service Missing Party', $2)",
              [id.TA, `r5b-svc-${randomUUID()}@example.test`],
            ),
            "service_role insert omitting party_id",
          ).toBe("23502");
          expect(
            await failure(
              db,
              "insert into public.donors (tenant_id, party_id, name, email) values ($1, null, 'Service Null Party', $2)",
              [id.TA, `r5b-svc-null-${randomUUID()}@example.test`],
            ),
            "service_role insert with NULL party_id",
          ).toBe("23502");
          expect(
            await failure(
              db,
              "update public.donors set party_id = null where id = $1",
              [id.dA],
            ),
            "service_role update clearing party_id",
          ).toBe("23502");
        } finally {
          await db.query("rollback to savepoint service_probe");
        }

        await db.query("savepoint guard_probe");
        try {
          await db.query(
            "select set_config('app.current_tenant_id', $1, true)",
            [id.TA],
          );
          await db.query("set local role tenant_guard");
          expect(
            await failure(
              db,
              "insert into public.donors (tenant_id, name) values ($1, 'Guard Missing Party')",
              [id.TA],
            ),
            "tenant_guard insert omitting party_id",
          ).toBe("23502");
          expect(
            await failure(
              db,
              "insert into public.donors (tenant_id, party_id, name) values ($1, null, 'Guard Null Party')",
              [id.TA],
            ),
            "tenant_guard insert with NULL party_id",
          ).toBe("23502");
        } finally {
          await db.query("rollback to savepoint guard_probe");
        }

        for (const [role, who] of [
          ["authenticated", caller(id, "US", "mS", "TA")],
          ["authenticated", caller(id, "UM", "mM", "TA")],
          ["anon", {}],
        ] as const) {
          const inserted = await queryAs(
            role,
            who,
            `insert into public.donors (tenant_id, name) values ('${id.TA}', 'Role Missing Party')`,
          );
          expect(inserted.code, `${role} insert`).toBe("42501");
          const updated = await queryAs(
            role,
            who,
            `update public.donors set party_id = null where id = '${id.dA}'`,
          );
          expect(updated.code, `${role} update`).toBe("42501");
        }

        const missing = await db.query(
          "select count(*)::int as n from public.donors where party_id is null",
        );
        expect(missing.rows[0].n).toBe(0);
      }));

    it("2. when any donor has no Party, the r5b migration gate refuses with 23502 naming the count and leaves the trigger, function, column and every row unchanged", () =>
      tx(db, async () => {
        const r5b = migration("_wp5_r5b_donor_party_required");
        const upBody = transactionBody(readFileSync(r5b, "utf8"));
        const downBody = transactionBody(downSql(r5b));
        const committedQuery = checkSql(r5b);

        await db.query(fixtureSql(id));
        await db.query(downBody);

        const nullInTenant = randomUUID();
        const nullNoTenant = randomUUID();
        await db.query(
          "alter table public.donors disable trigger donors_fill_party_after_insert_temp",
        );
        await db.query(
          "insert into public.donors (id, tenant_id, party_id, name, email) values ($1, $2, null, 'Null In Tenant', $3)",
          [nullInTenant, id.TA, `r5b-gate-a-${nullInTenant}@example.test`],
        );
        await db.query(
          "alter table public.donors enable trigger donors_fill_party_after_insert_temp",
        );
        await db.query(
          "insert into public.donors (id, tenant_id, party_id, name, email) values ($1, null, null, 'Null No Tenant', $2)",
          [nullNoTenant, `r5b-gate-b-${nullNoTenant}@example.test`],
        );

        const readState = async () => ({
          nullable: (
            await db.query(
              "select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'donors' and column_name = 'party_id'",
            )
          ).rows[0].is_nullable,
          triggers: (
            await db.query(
              "select tgname, tgenabled from pg_trigger where tgrelid = 'public.donors'::regclass and not tgisinternal order by tgname",
            )
          ).rows,
          fnPresent: (
            await db.query(
              "select to_regprocedure('public.donors_fill_party_after_insert_temp()') is not null as present",
            )
          ).rows[0].present,
          rows: (
            await db.query(
              "select id, tenant_id, party_id, name from public.donors where id = any($1::uuid[]) order by id",
              [[nullInTenant, nullNoTenant, id.dA]],
            )
          ).rows,
          committed: Object.values(
            (await db.query(committedQuery)).rows[0] as Record<string, unknown>,
          )[0],
        });

        const before = await readState();
        expect(before.nullable).toBe("YES");
        expect(before.fnPresent).toBe(true);
        expect(before.committed).toBe(false);
        expect(before.triggers).toContainEqual({
          tgname: "donors_fill_party_after_insert_temp",
          tgenabled: "O",
        });

        await db.query("savepoint gate_probe");
        let caught: { code?: string; message?: string } = {};
        try {
          await db.query(upBody);
        } catch (error) {
          caught = error as { code?: string; message?: string };
        } finally {
          await db.query("rollback to savepoint gate_probe");
        }

        expect(caught.code).toBe("23502");
        expect(caught.message).toMatch(
          /2 donors have no Party; nothing was changed/,
        );
        expect(caught.message).not.toContain(nullInTenant);
        expect(caught.message).not.toContain(nullNoTenant);

        expect(await readState()).toEqual(before);
      }));
  },
);
