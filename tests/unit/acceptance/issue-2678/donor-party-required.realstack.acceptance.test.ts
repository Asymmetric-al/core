import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkSql, downSql } from "./assignment-keys.helpers";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  keepAs,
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
    const keep = keepAs(db, id);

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

    it("3. after r5b, no pg_proc function inserts into donors without party_id, begin_donation_saga, atomic_create_donation_with_audit, add_partner and private.insert_giver_donor succeed directly without the fill trigger, and wp8a-rest2a-guest.realstack executes the first paid-gift payment writer path on the migrated schema in the migrate job", () =>
      tx(db, async () => {
        const col = await db.query(
          "select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'donors' and column_name = 'party_id'",
        );
        expect(col.rows).toEqual([{ is_nullable: "NO" }]);
        const fill = await db.query(
          "select to_regprocedure('public.donors_fill_party_after_insert_temp()') as oid",
        );
        expect(fill.rows[0].oid).toBeNull();

        const writers = await db.query(
          `select n.nspname || '.' || p.proname as fn, p.prosrc
             from pg_proc p
             join pg_namespace n on n.oid = p.pronamespace
            where n.nspname not in ('pg_catalog', 'information_schema')
              and p.prokind in ('f', 'p')
              and p.prosrc ~* 'insert[[:space:]]+into[[:space:]]+(public\\.)?donors[[:space:]]*\\('
            order by 1`,
        );
        const omitting = writers.rows.filter((row) => {
          const matches = [
            ...String(row.prosrc).matchAll(
              /insert\s+into\s+(?:public\.)?donors\s*\(([^)]*)\)/gi,
            ),
          ];
          return (
            matches.length === 0 ||
            matches.some((m) => !/\bparty_id\b/i.test(m[1] ?? ""))
          );
        });
        expect(omitting.map((r) => r.fn)).toEqual([]);
        expect(writers.rows.map((r) => r.fn)).toEqual([
          "private.insert_giver_donor",
          "public.atomic_create_donation_with_audit",
          "public.begin_donation_saga",
          "tenant_guard.add_partner",
          "tenant_guard.money_apply_payment_event",
        ]);

        await db.query(fixtureSql(id));
        const verifyDonor = async (donorId: string, expectedParty?: string) => {
          const r = await db.query(
            `select d.tenant_id, d.party_id, p.tenant_id as party_tenant
               from public.donors d
               join public.parties p on p.id = d.party_id
              where d.id = $1`,
            [donorId],
          );
          expect(r.rows).toHaveLength(1);
          expect(r.rows[0].tenant_id).toBe(id.TA);
          expect(r.rows[0].party_tenant).toBe(id.TA);
          expect(typeof r.rows[0].party_id).toBe("string");
          if (expectedParty) expect(r.rows[0].party_id).toBe(expectedParty);
        };

        const freshSaga = randomUUID();
        await db.query(
          "insert into auth.users (id, email) values ($1::uuid, 'r5b-saga-' || $1::text || '@example.test')",
          [freshSaga],
        );
        const sagaSignedIn = await db.query(
          "select public.begin_donation_saga(p_tenant_id => $1, p_profile_id => $2, p_actor_user_id => $2, p_amount => 500, p_idempotency_key => $3) as r",
          [id.TA, freshSaga, randomUUID()],
        );
        await verifyDonor(sagaSignedIn.rows[0].r.donor_id as string);

        const sagaLinked = await db.query(
          "select public.begin_donation_saga(p_tenant_id => $1, p_profile_id => $2, p_actor_user_id => $2, p_amount => 600, p_idempotency_key => $3) as r",
          [id.TA, id.UM2, randomUUID()],
        );
        await verifyDonor(sagaLinked.rows[0].r.donor_id as string, id.pM2);

        const sagaGuest = await db.query(
          "select public.begin_donation_saga(p_tenant_id => $1, p_profile_id => null, p_actor_user_id => $2, p_amount => 700, p_idempotency_key => $3) as r",
          [id.TA, id.US, randomUUID()],
        );
        await verifyDonor(sagaGuest.rows[0].r.donor_id as string);

        const freshAtomic = randomUUID();
        await db.query(
          "insert into auth.users (id, email) values ($1::uuid, 'r5b-atomic-' || $1::text || '@example.test')",
          [freshAtomic],
        );
        const atomicSignedIn = await db.query(
          "select public.atomic_create_donation_with_audit(p_tenant_id => $1, p_donor_profile_id => $2, p_actor_user_id => $2, p_missionary_id => null, p_amount => 300) as r",
          [id.TA, freshAtomic],
        );
        await verifyDonor(atomicSignedIn.rows[0].r.donor_id as string);

        const atomicGuest = await db.query(
          "select public.atomic_create_donation_with_audit(p_tenant_id => $1, p_donor_profile_id => null, p_actor_user_id => $2, p_missionary_id => null, p_amount => 400) as r",
          [id.TA, id.US],
        );
        await verifyDonor(atomicGuest.rows[0].r.donor_id as string);

        const partner = await keep(
          "authenticated",
          caller(id, "UM", "mM", "TA"),
          `select public.add_partner('${id.TA}', '${randomUUID()}', 'R5B Partner', '+1 555 0199', 'Individual', 'Monthly', 'Here', '${randomUUID()}') as r`,
        );
        expect(partner.code, partner.message).toBeNull();
        const partnerResult = partner.rows[0]?.r as {
          donorId: string;
          partyId: string;
        };
        await verifyDonor(partnerResult.donorId, partnerResult.partyId);

        await db.query("savepoint giver_donor");
        let giverId = "";
        let giverParty = "";
        try {
          await db.query(
            "select set_config('app.current_tenant_id', $1, true)",
            [id.TA],
          );
          await db.query("set local role tenant_guard");
          giverParty = (
            await db.query(
              "select public.donor_party_for_insert($1, null, 'R5B Giver', $2) as id",
              [id.TA, `r5b-giver-${randomUUID()}@example.test`],
            )
          ).rows[0].id as string;
          giverId = (
            await db.query(
              "select private.insert_giver_donor($1, $2, 'R5B Giver', $3, null) as id",
              [id.TA, giverParty, `r5b-giver-${randomUUID()}@example.test`],
            )
          ).rows[0].id as string;
          await db.query("reset role");
        } finally {
          await db.query("release savepoint giver_donor");
        }
        await verifyDonor(giverId, giverParty);
      }));
  },
);
