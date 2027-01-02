import { tx } from "../shared/postgres";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  keepAs,
  caller,
  checkSql,
  downSql,
  fixtureIds,
  fixtureSql,
  migration,
  readPgFailure,
} from "./harness";
import {
  readColumn,
  readInteger,
  readRowId,
  readRow,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

async function failure(db: Client, sql: string, params: unknown[] = []) {
  await db.query("savepoint probe");

  try {
    await db.query(sql, params);

    return null;
  } catch (error) {
    return readPgFailure(error).code ?? "?";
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
    const db = new Client({ connectionString: ADMIN_URL });
    const id = fixtureIds();
    const queryAs = asRole(db, id);
    const keep = keepAs(db, id);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("1. after r5b, donors.party_id is NOT NULL, the temporary fill trigger and its function are absent, and no role or path can commit a donor without a Party (D-18, AL-2678 WP5 claim A: the provenance trigger zy_donor_email_provenance writes only private.donor_email_provenance; D-18, AL-2678 worker-keys expand: zz_wp5_assignment_key_{insert,update} are dropped once commands write ministry_assignment_id directly; D-18, AL-2681 donor giving zero rows: donors_donor_giving and donors_donor_giving_delete are added and write only private.donor_giving; D-18, AL-2686 WP13 people: import_person_touch_ministry_assignment_id and import_person_touch_self are added and write only private.import_bindings; D-18, AL-2671: donors_crm_giving and donors_crm_giving_update are added and refresh only private.crm_donor_giving; AL-570 adds donors_record_party_kind to record donor facts and refuse households, AL-2278 checks redirects when a donor moves, AL-2683 keeps the erased donor’s contact fields empty without changing the Party key)", () =>
      tx(db, async () => {
        await db.query(fixtureSql(id));

        const col = await db.query(
          "select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'donors' and column_name = 'party_id'",
        );

        expect(col.rows).toEqual([{ is_nullable: "NO" }]);

        const triggers = await db.query(
          "select tgname from pg_trigger where tgrelid = 'public.donors'::regclass and not tgisinternal order by tgname",
        );

        expect(triggers.rows.map((r) => readColumn(r, "tgname"))).toEqual([
          "donors_crm_giving",
          "donors_crm_giving_update",
          "donors_donor_giving",
          "donors_donor_giving_delete",
          "donors_guard_redirected_move",
          "donors_record_party_kind",
          "import_person_touch_ministry_assignment_id",
          "import_person_touch_self",
          "keep_donor_erased",
          "zy_donor_email_provenance",
        ]);

        const fn = await db.query(
          "select to_regprocedure('public.donors_fill_party_after_insert_temp()') as oid",
        );

        expect(readColumn(fn.rows[0], "oid")).toBeNull();

        await expect(
          failure(
            db,
            "insert into public.donors (tenant_id, name, email) values ($1, 'Missing Party', $2)",
            [id.TA, `r5b-omit-${randomUUID()}@example.test`],
          ),
          "postgres insert omitting party_id",
        ).resolves.toBe("23502");

        await expect(
          failure(
            db,
            "insert into public.donors (tenant_id, party_id, name, email) values ($1, null, 'Null Party', $2)",
            [id.TA, `r5b-null-${randomUUID()}@example.test`],
          ),
          "postgres insert with explicit NULL party_id",
        ).resolves.toBe("23502");

        await expect(
          failure(
            db,
            "insert into public.donors (name, email) values ('No Tenant', $1)",
            [`r5b-notenant-${randomUUID()}@example.test`],
          ),
          "postgres insert with NULL tenant_id and NULL party_id",
        ).resolves.toBe("23502");

        await expect(
          failure(
            db,
            "update public.donors set party_id = null where id = $1",
            [id.dA],
          ),
          "postgres update clearing party_id",
        ).resolves.toBe("23502");

        await expect(
          failure(
            db,
            "update public.donors set tenant_id = null where id = $1",
            [id.dA],
          ),
          "postgres update clearing tenant_id while party_id is NOT NULL",
        ).resolves.toBe("23514");

        await db.query("savepoint replica_probe");

        try {
          await db.query("set local session_replication_role = replica");
          await expect(
            failure(
              db,
              "insert into public.donors (tenant_id, name, email) values ($1, 'Replica Missing Party', $2)",
              [id.TA, `r5b-replica-${randomUUID()}@example.test`],
            ),
            "replica-mode insert bypassing triggers still hits NOT NULL",
          ).resolves.toBe("23502");
        } finally {
          await db.query("rollback to savepoint replica_probe");
        }

        await db.query("savepoint service_probe");

        try {
          await db.query(
            "grant insert, update on table public.donors to service_role",
          );
          await db.query("set local role service_role");
          await expect(
            failure(
              db,
              "insert into public.donors (tenant_id, name, email) values ($1, 'Service Missing Party', $2)",
              [id.TA, `r5b-svc-${randomUUID()}@example.test`],
            ),
            "service_role insert omitting party_id",
          ).resolves.toBe("23502");
          await expect(
            failure(
              db,
              "insert into public.donors (tenant_id, party_id, name, email) values ($1, null, 'Service Null Party', $2)",
              [id.TA, `r5b-svc-null-${randomUUID()}@example.test`],
            ),
            "service_role insert with NULL party_id",
          ).resolves.toBe("23502");
          await expect(
            failure(
              db,
              "update public.donors set party_id = null where id = $1",
              [id.dA],
            ),
            "service_role update clearing party_id",
          ).resolves.toBe("23502");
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
          await expect(
            failure(
              db,
              "insert into public.donors (tenant_id, name) values ($1, 'Guard Missing Party')",
              [id.TA],
            ),
            "tenant_guard insert omitting party_id",
          ).resolves.toBe("23502");
          await expect(
            failure(
              db,
              "insert into public.donors (tenant_id, party_id, name) values ($1, null, 'Guard Null Party')",
              [id.TA],
            ),
            "tenant_guard insert with NULL party_id",
          ).resolves.toBe("23502");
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

        expect(readInteger(readColumn(missing.rows[0], "n"))).toBe(0);
      }));

    it("2. when any donor has no Party, the r5b migration gate refuses with 23502 naming the count and leaves the trigger, function, column and every row unchanged", () =>
      tx(db, async () => {
        const r5b = migration("_wp5_r5b_donor_party_required");
        const upBody = transactionBody(readFileSync(r5b, "utf-8"));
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
          nullable: readColumn(
            (
              await db.query(
                "select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'donors' and column_name = 'party_id'",
              )
            ).rows[0],
            "is_nullable",
          ),
          triggers: (
            await db.query(
              "select tgname, tgenabled from pg_trigger where tgrelid = 'public.donors'::regclass and not tgisinternal order by tgname",
            )
          ).rows,
          fnPresent: readColumn(
            (
              await db.query(
                "select to_regprocedure('public.donors_fill_party_after_insert_temp()') is not null as present",
              )
            ).rows[0],
            "present",
          ),
          rows: (
            await db.query(
              "select id, tenant_id, party_id, name from public.donors where id = any($1::uuid[]) order by id",
              [[nullInTenant, nullNoTenant, id.dA]],
            )
          ).rows,
          committed: Object.values(
            readRow((await db.query(committedQuery)).rows[0]),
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
        let caught: ReturnType<typeof readPgFailure> = {};

        try {
          await db.query(upBody);
        } catch (error) {
          caught = readPgFailure(error);
        } finally {
          await db.query("rollback to savepoint gate_probe");
        }

        expect(caught.code).toBe("23502");
        expect(caught.message).toMatch(
          /2 donors have no Party; nothing was changed/,
        );
        expect(caught.message).not.toContain(nullInTenant);
        expect(caught.message).not.toContain(nullNoTenant);

        await expect(readState()).resolves.toEqual(before);
      }));

    it("3. after r5b, no pg_proc function inserts into donors without party_id, add_partner and private.insert_giver_donor succeed directly (D-18, AL-2681 WP8b: begin_donation_saga and atomic_create_donation_with_audit, which this case also ran at the base, are dropped; D-18, AL-2686 WP13 people: private.import_create_person_or_fund inserts each imported donor with its Party) without the fill trigger, and wp8a-rest2a-guest.realstack executes the first paid-gift payment writer path on the migrated schema in the migrate job", () =>
      tx(db, async () => {
        const col = await db.query(
          "select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'donors' and column_name = 'party_id'",
        );

        expect(col.rows).toEqual([{ is_nullable: "NO" }]);

        const fill = await db.query(
          "select to_regprocedure('public.donors_fill_party_after_insert_temp()') as oid",
        );

        expect(readColumn(fill.rows[0], "oid")).toBeNull();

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
            ...String(readColumn(row, "prosrc")).matchAll(
              /insert\s+into\s+(?:public\.)?donors\s*\(([^)]*)\)/gi,
            ),
          ];

          return (
            matches.length === 0 ||
            matches.some((m) => !/\bparty_id\b/i.test(m[1] ?? ""))
          );
        });

        expect(omitting.map((r) => readColumn(r, "fn"))).toEqual([]);
        expect(writers.rows.map((r) => readColumn(r, "fn"))).toEqual([
          "private.import_create_person_or_fund",
          "private.insert_crm_donor",
          "private.insert_crm_organization_donor",
          "private.insert_giver_donor",
          "tenant_guard.add_partner",
          "tenant_guard.money_apply_payment_event",
        ]);

        await db.query(fixtureSql(id));

        const verifyDonor = async (donorId: string, expectedParty: string) => {
          const r = await db.query(
            `select d.tenant_id, d.party_id, p.tenant_id as party_tenant
               from public.donors d
               join public.parties p on p.id = d.party_id
              where d.id = $1`,
            [donorId],
          );

          expect(r.rows).toHaveLength(1);
          expect(readColumn(r.rows[0], "tenant_id")).toBe(id.TA);
          expect(readColumn(r.rows[0], "party_tenant")).toBe(id.TA);
          expect(readColumn(r.rows[0], "party_id")).toBeTypeOf("string");

          expect(readColumn(r.rows[0], "party_id")).toBe(expectedParty);
        };

        const partner = await keep(
          "authenticated",
          caller(id, "UM", "mM", "TA"),
          `select public.add_partner('${id.TA}', '${randomUUID()}', 'R5B Partner', '+1 555 0199', 'Individual', 'Monthly', 'Here', '${randomUUID()}') as r`,
        );

        expect(partner.code, partner.message).toBeNull();

        const partnerResult = readRow(partner.rows[0]?.r);

        await verifyDonor(
          readText(partnerResult.donorId),
          readText(partnerResult.partyId),
        );

        await db.query("savepoint giver_donor");
        let giverId = "";
        let giverParty = "";

        try {
          await db.query(
            "select set_config('app.current_tenant_id', $1, true)",
            [id.TA],
          );
          await db.query("set local role tenant_guard");
          giverParty = readRowId(
            (
              await db.query(
                "select public.donor_party_for_insert($1, null, 'R5B Giver', $2) as id",
                [id.TA, `r5b-giver-${randomUUID()}@example.test`],
              )
            ).rows[0],
          );
          giverId = readRowId(
            (
              await db.query(
                "select private.insert_giver_donor($1, $2, 'R5B Giver', $3, null) as id",
                [id.TA, giverParty, `r5b-giver-${randomUUID()}@example.test`],
              )
            ).rows[0],
          );
          await db.query("reset role");
        } finally {
          await db.query("release savepoint giver_donor");
        }

        await verifyDonor(giverId, giverParty);
      }));
  },
);
