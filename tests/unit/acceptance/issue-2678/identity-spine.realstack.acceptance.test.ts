import { tx } from "../shared/postgres";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  caller,
  fixtureIds,
  fixtureSql,
  migration,
  preflight,
  readPgFailure,
  readResponseRows,
  readResponse,
} from "./harness";
import { readColumn, readRowId, readRow } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const SPINE = migration("_parties_account_links_and_own_rows");
const PERSONS = migration("_drop_persons_scaffold");

async function failure(db: Client, sql: string) {
  await db.query("savepoint failure");

  try {
    await db.query(sql);

    return null;
  } catch (error) {
    return readPgFailure(error).code ?? "?";
  } finally {
    await db.query("rollback to savepoint failure");
  }
}

describe.skipIf(!ADMIN_URL)(
  "AL-2678 identity spine (plan WP5, rulings W5-R2 and W5-R3)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = fixtureIds();
    const queryAs = asRole(db, id);
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("parties carries the Phase 10 fields with their defaults and checks; donors, missionaries, funds and parties carry a nullable import batch", async () => {
      const columns = await db.query<{
        table_name: string;
        column_name: string;
        is_nullable: string;
        column_default: string | null;
      }>(`select table_name, column_name, is_nullable, column_default
      from information_schema.columns
     where table_schema = 'public'
       and ((table_name = 'parties') or (table_name in ('donors', 'missionaries', 'funds') and column_name in ('party_id', 'import_batch_id')))
     order by table_name, column_name`);

      const columnsByName = Object.fromEntries(
        columns.rows.map((r) => [
          `${r.table_name}.${r.column_name}`,
          [readColumn(r, "is_nullable"), readColumn(r, "column_default")],
        ]),
      );

      expect(columnsByName["parties.security_level"]).toEqual([
        "NO",
        "'standard'::text",
      ]);
      expect(columnsByName["parties.security_level_source"]).toEqual([
        "NO",
        "'unreviewed_default'::text",
      ]);
      expect(columnsByName["parties.do_not_publish"]).toEqual(["NO", "false"]);
      expect(columnsByName["parties.public_alias"]?.[0]).toBe("YES");
      expect(columnsByName["parties.display_name"]?.[0]).toBe("NO");

      for (const t of ["parties", "donors", "missionaries", "funds"]) {
        expect(columnsByName[`${t}.import_batch_id`], t).toEqual(["YES", null]);
      }

      expect(columnsByName["donors.party_id"]?.[0]).toBe("NO");
      expect(columnsByName["missionaries.party_id"]?.[0]).toBe("NO");
      await tx(db, async () => {
        await db.query(fixtureSql(id));

        for (const [set, code] of [
          ["security_level = 'secret'", "23514"],
          ["security_level_source = 'guess'", "23514"],
          ["security_level_source = 'country_default'", null],
        ] as const) {
          await expect(
            failure(
              db,
              `update public.parties set ${set} where id = '${id.pDA}'`,
            ),
            set,
          ).resolves.toBe(code);
        }

        await expect(
          failure(
            db,
            `insert into public.missionaries (tenant_id, legal_entity_id) values ('${id.TA}', '${id.TA}')`,
          ),
        ).resolves.toBe("23502");
        await expect(
          failure(
            db,
            `insert into public.missionaries (tenant_id, legal_entity_id, party_id) values ('${id.TA}', '${id.TA}', '${id.pMA}')`,
          ),
          "one assignment per tenant and Party",
        ).resolves.toBe("23505");
        await expect(
          failure(
            db,
            `update public.donors set party_id = '${id.pDAB}' where id = '${id.dA}'`,
          ),
          "a donor's Party is in its tenant",
        ).resolves.toBe("23503");
        await expect(
          failure(
            db,
            `insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ('${id.TA}', '${id.US}', '${id.pDAB}', 'account_claim')`,
          ),
          "a link's Party is in its tenant",
        ).resolves.toBe("23503");
        await expect(
          failure(
            db,
            `insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ('${id.TA}', '${id.UDA}', '${id.pD2}', 'account_claim')`,
          ),
          "one link per login and tenant",
        ).resolves.toBe("23505");
      });
    });

    it("signed-in users hold SELECT on parties and account_links and no insert or update privilege on any column of either", async () => {
      const r = await db.query<{
        relname: string;
        attname: string;
        ins: boolean;
        upd: boolean;
        anon_sel: boolean;
        sel: boolean;
        forced: boolean;
      }>(`select c.relname, a.attname,
        has_column_privilege('authenticated', c.oid, a.attnum, 'INSERT') ins,
        has_column_privilege('authenticated', c.oid, a.attnum, 'UPDATE') upd,
        has_column_privilege('anon', c.oid, a.attnum, 'SELECT') anon_sel,
        has_table_privilege('authenticated', c.oid, 'SELECT') sel,
        c.relforcerowsecurity forced
      from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
     where c.oid in ('public.parties'::regclass, 'public.account_links'::regclass)`);

      expect(r.rows.length).toBeGreaterThan(10);

      for (const row of r.rows) {
        expect(
          [row.ins, row.upd, row.anon_sel, row.sel, row.forced],
          `${row.relname}.${row.attname}`,
        ).toEqual([false, false, false, true, true]);
      }
    });

    describe("the donor Party contract after r5b (W5-R2, amended; D-18: r5b drops donors_fill_party_after_insert_temp and sets donors.party_id NOT NULL)", () => {
      it("D-18 (AL-2678 r5b drops donors_fill_party_after_insert_temp and its function; AL-2678 worker-keys expand drops zz_wp5_assignment_key_{insert,update} once commands write ministry_assignment_id directly; AL-2681 donor giving zero rows adds donors_donor_giving and donors_donor_giving_delete; AL-2686 WP13 people adds import_person_touch_ministry_assignment_id and import_person_touch_self; AL-2671 CRM kept giving adds donors_crm_giving and donors_crm_giving_update; AL-570 adds donors_record_party_kind to record donor facts and refuse households, AL-2278 checks redirects when a donor moves): the provenance trigger zy_donor_email_provenance, an AFTER ROW definer owned by postgres that writes only private.donor_email_provenance, the two donor giving triggers, definers owned by postgres that write only private.donor_giving and name no Party, the two import touch triggers, AFTER ROW definers owned by postgres that write only private.import_bindings, and the two CRM kept giving triggers, AFTER definers owned by postgres that only refresh private.crm_donor_giving, plus the AFTER ROW party kind and redirect checks, and the BEFORE UPDATE guard that keeps an erased donor anonymous are the only triggers on donors", async () => {
        const r =
          await db.query(`select t.tgname, t.tgtype, p.prosecdef, pg_get_userbyid(p.proowner) owner, p.proconfig
        from pg_trigger t join pg_proc p on p.oid = t.tgfoid
       where t.tgrelid = 'public.donors'::regclass and not t.tgisinternal order by t.tgname`);

        expect(r.rows).toEqual([
          {
            tgname: "donors_crm_giving",
            tgtype: 4,
            prosecdef: true,
            owner: "postgres",
            proconfig: ['search_path=""'],
          },
          {
            tgname: "donors_crm_giving_update",
            tgtype: 17,
            prosecdef: true,
            owner: "postgres",
            proconfig: ['search_path=""'],
          },
          {
            tgname: "donors_donor_giving",
            tgtype: 4,
            prosecdef: true,
            owner: "postgres",
            proconfig: ['search_path=""'],
          },
          {
            tgname: "donors_donor_giving_delete",
            tgtype: 11,
            prosecdef: true,
            owner: "postgres",
            proconfig: ['search_path=""'],
          },
          {
            tgname: "donors_guard_redirected_move",
            tgtype: 17,
            prosecdef: true,
            owner: "postgres",
            proconfig: ['search_path=""'],
          },
          {
            tgname: "donors_record_party_kind",
            tgtype: 21,
            prosecdef: true,
            owner: "postgres",
            proconfig: ['search_path=""'],
          },
          {
            tgname: "import_person_touch_ministry_assignment_id",
            tgtype: 29,
            prosecdef: true,
            owner: "postgres",
            proconfig: ['search_path=""'],
          },
          {
            tgname: "import_person_touch_self",
            tgtype: 25,
            prosecdef: true,
            owner: "postgres",
            proconfig: ['search_path=""'],
          },
          {
            tgname: "keep_donor_erased",
            tgtype: 19,
            prosecdef: true,
            owner: "postgres",
            proconfig: ['search_path=""'],
          },
          {
            tgname: "zy_donor_email_provenance",
            tgtype: 21,
            prosecdef: true,
            owner: "postgres",
            proconfig: ['search_path=""'],
          },
        ]);

        const giving = await db.query<{
          proname: string;
          prosrc: string;
        }>(`select p.proname, p.prosrc
        from pg_trigger t join pg_proc p on p.oid = t.tgfoid
       where t.tgrelid = 'public.donors'::regclass and not t.tgisinternal
         and t.tgname in ('donors_donor_giving', 'donors_donor_giving_delete') order by p.proname`);

        expect(
          giving.rows.map((row) => ({
            proname: row.proname,
            namesParty: /part(?:y|ies)/i.test(row.prosrc),
            writesDonorGiving:
              /\b(?:insert\s+into|delete\s+from)\s+private\.donor_giving\b/i.test(
                row.prosrc,
              ),
            writesElsewhere:
              /\b(?:insert\s+into|delete\s+from|merge\s+into|truncate|update\s+\w)/i.test(
                row.prosrc.replaceAll(
                  /\b(?:insert\s+into|delete\s+from)\s+private\.donor_giving\b/gi,
                  "",
                ),
              ),
          })),
        ).toEqual([
          {
            proname: "donor_giving_after_donors",
            namesParty: false,
            writesDonorGiving: true,
            writesElsewhere: false,
          },
          {
            proname: "donor_giving_before_donor_delete",
            namesParty: false,
            writesDonorGiving: true,
            writesElsewhere: false,
          },
        ]);
        expect(
          readColumn(
            (
              await db.query(
                "select to_regprocedure('public.donors_fill_party_after_insert_temp()') as oid",
              )
            ).rows[0],
            "oid",
          ),
        ).toBeNull();
      });

      it("gives each server writer's new donor its own Party in the donor's tenant and no account link; a gift that meets an existing donor makes none; a donor with no tenant gets none (D-18, AL-2681 WP8b: the two legacy gift writers are dropped, so each first donor is the Party writer's insert they made, stored as its owner)", () =>
        tx(db, async () => {
          await db.query(fixtureSql(id));
          const newUser = randomUUID();
          await db.query(
            "insert into auth.users (id, email) values ($1::uuid, 'acc2678-gift-' || $1::text || '@example.test')",
            [newUser],
          );
          await db.query(
            "update public.profiles set display_name = 'Gift Giver', full_name = 'Gift Full' where id = $1",
            [newUser],
          );

          const parties = async () =>
            Number(
              readColumn(
                (
                  await db.query(
                    "select count(*) n from public.parties where tenant_id = $1",
                    [id.TA],
                  )
                ).rows[0],
                "n",
              ),
            );

          const links = async () =>
            Number(
              readColumn(
                (
                  await db.query(
                    "select count(*) n from public.account_links where tenant_id = $1",
                    [id.TA],
                  )
                ).rows[0],
                "n",
              ),
            );

          const startParties = await parties();
          const startLinks = await links();
          await db.query(
            `insert into public.donors (tenant_id, party_id, profile_id, giving_preferences, total_given)
             select $1, public.donor_party_for_insert($1, $2, null, null), $2, '{}'::jsonb, 0
              where not exists (select 1 from public.donors where tenant_id = $1 and profile_id = $2)`,
            [id.TA, newUser],
          );

          const donor = await db.query(
            `select d.party_id, p.tenant_id, p.display_name from public.donors d join public.parties p on p.id = d.party_id
            where d.tenant_id = $1 and d.profile_id = $2`,
            [id.TA, newUser],
          );

          const partyId: unknown = expect.any(String);

          expect(donor.rows).toEqual([
            {
              party_id: partyId,
              tenant_id: id.TA,
              display_name: "Gift Giver",
            },
          ]);
          await expect(parties()).resolves.toBe(startParties + 1);

          await db.query(
            `insert into public.donors (tenant_id, party_id, profile_id, giving_preferences, total_given)
             select $1, public.donor_party_for_insert($1, $2, null, null), $2, '{}'::jsonb, 0
              where not exists (select 1 from public.donors where tenant_id = $1 and profile_id = $2)`,
            [id.TA, newUser],
          );
          await db.query(
            `insert into public.donors (tenant_id, party_id, profile_id, giving_preferences, total_given)
             select $1, public.donor_party_for_insert($1, $2, null, null), $2, '{}'::jsonb, 0
              where not exists (select 1 from public.donors where tenant_id = $1 and profile_id = $2)`,
            [id.TA, id.UDA],
          );
          await expect(
            parties(),
            "gifts that meet existing donors make no Party",
          ).resolves.toBe(startParties + 1);

          const atomicUser = randomUUID();
          await db.query(
            `insert into auth.users (id, email) values ($1::uuid, 'acc2678-atomic-' || $1::text || '@example.test')`,
            [atomicUser],
          );
          await db.query(
            `insert into public.donors (tenant_id, party_id, profile_id, giving_preferences, total_given)
             select $1, public.donor_party_for_insert($1, $2, null, null), $2, '{}'::jsonb, 0
              where not exists (select 1 from public.donors where tenant_id = $1 and profile_id = $2)`,
            [id.TA, atomicUser],
          );

          const inserted = await db.query(
            "insert into public.donors (tenant_id, party_id, profile_id, giving_preferences, total_given) values ($1, public.donor_party_for_insert($1, null, null, null), null, '{}'::jsonb, 0) returning id, stripe_customer_id, profile_id",
            [id.TA],
          );

          expect(Object.keys(readRow(inserted.rows[0])).sort()).toEqual([
            "id",
            "profile_id",
            "stripe_customer_id",
          ]);
          await expect(
            failure(
              db,
              `insert into public.donors (tenant_id, profile_id, giving_preferences, total_given) values ('${id.TA}', null, '{}'::jsonb, 0)`,
            ),
            "r5b refuses a donor insert without party_id",
          ).resolves.toBe("23502");
          await expect(
            failure(
              db,
              "insert into public.donors (name, email) values ('No tenant', 'acc2678-no-tenant-' || gen_random_uuid() || '@example.test')",
            ),
            "r5b refuses a donor insert with neither tenant nor Party",
          ).resolves.toBe("23502");
          await expect(parties()).resolves.toBe(startParties + 3);

          const filled = await db.query(
            `select d.id, d.party_id is not null filled, p.tenant_id = d.tenant_id same_tenant
             from public.donors d left join public.parties p on p.id = d.party_id
            where d.id = $1 or d.profile_id = $2`,
            [readRowId(inserted.rows[0]), atomicUser],
          );

          const byId = Object.fromEntries(
            filled.rows.map((r) => [
              readRowId(r),
              [readColumn(r, "filled"), readColumn(r, "same_tenant")],
            ]),
          );

          expect(byId[readRowId(inserted.rows[0])]).toEqual([true, true]);
          expect(filled.rows).toHaveLength(2);
          await expect(
            links(),
            "the trigger never links an account",
          ).resolves.toBe(startLinks);

          const orphans = await db.query(
            `select count(*) n from public.parties p
            where p.tenant_id in ($1, $2)
              and not exists (select 1 from public.donors d where d.party_id = p.id)
              and not exists (select 1 from public.missionaries m where m.party_id = p.id)`,
            [id.TA, id.TB],
          );

          expect(orphans.rows).toEqual([{ n: "0" }]);
        }));

      it("reuses the Party a person already has in the organization: a linked missionary's first donor, stored by the Party writer's insert the dropped begin_donation_saga made (D-18, AL-2681 WP8b), makes no second Party and the person reads the new donor record as their own; a missionary with no link reuses the missionary row's Party (D-18, AL-2678 WP5-Expand: 'with no link' named the base's tie through missionaries.profile_id; the missionary's login is now its account link to the row's Party, here the one WP8b's catch-up gave it, and that link is the only one written)", () =>
        tx(db, async () => {
          await db.query(fixtureSql(id));
          const donorMembership = randomUUID();
          await db.query(
            "insert into authz.memberships (id, user_id, tenant_id, role, is_active) values ($1, $2, $3, 'donor', true)",
            [donorMembership, id.UM2, id.TA],
          );

          const count = async (table: string) =>
            Number(
              readColumn(
                (
                  await db.query(
                    `select count(*) n from public.${table} where tenant_id = $1`,
                    [id.TA],
                  )
                ).rows[0],
                "n",
              ),
            );

          const parties = await count("parties");
          const links = await count("account_links");
          await db.query(
            `insert into public.donors (tenant_id, party_id, profile_id, giving_preferences, total_given)
             select $1, public.donor_party_for_insert($1, $2, null, null), $2, '{}'::jsonb, 0
              where not exists (select 1 from public.donors where tenant_id = $1 and profile_id = $2)`,
            [id.TA, id.UM2],
          );

          const linkedDonor = await db.query(
            "select id, party_id from public.donors where tenant_id = $1 and profile_id = $2",
            [id.TA, id.UM2],
          );

          const donorId: unknown = expect.any(String);

          expect(linkedDonor.rows).toEqual([{ id: donorId, party_id: id.pM2 }]);
          await expect(count("parties")).resolves.toBe(parties);
          await expect(count("account_links")).resolves.toBe(links);

          const own = await queryAs(
            "authenticated",
            {
              sub: "UM2",
              headers: {
                "x-asym-tenant": id.TA,
                "x-asym-assignment": donorMembership,
              },
            },
            "select id from public.donor_own_record()",
          );

          expect(own.code, own.message).toBeNull();
          expect(own.rows).toEqual([{ id: readRowId(linkedDonor.rows[0]) }]);

          const unlinked = randomUUID();
          const unlinkedParty = randomUUID();
          await db.query(
            "insert into auth.users (id, email) values ($1::uuid, 'acc2678-unlinked-' || $1::text || '@example.test')",
            [unlinked],
          );
          await db.query(
            "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Unlinked worker')",
            [unlinkedParty, id.TA],
          );
          await db.query(
            "insert into public.missionaries (tenant_id, party_id, legal_entity_id) values ($1, $2, $1)",
            [id.TA, unlinkedParty],
          );
          await db.query(
            "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
            [id.TA, unlinked, unlinkedParty],
          );
          await db.query(
            `insert into public.donors (tenant_id, party_id, profile_id, giving_preferences, total_given)
             select $1, public.donor_party_for_insert($1, $2, null, null), $2, '{}'::jsonb, 0
              where not exists (select 1 from public.donors where tenant_id = $1 and profile_id = $2)`,
            [id.TA, unlinked],
          );
          expect(
            (
              await db.query(
                "select party_id from public.donors where tenant_id = $1 and profile_id = $2",
                [id.TA, unlinked],
              )
            ).rows,
          ).toEqual([{ party_id: unlinkedParty }]);
          await expect(count("parties")).resolves.toBe(parties + 1);
          await expect(count("account_links")).resolves.toBe(links + 1);
        }));

      it("leaves the Add Partner browser insert refused (42501): signed-in users still hold no insert on donors", () =>
        tx(db, async () => {
          await db.query(fixtureSql(id));

          const result = await queryAs(
            "authenticated",
            caller(id, "UM", "mM", "TA"),
            `insert into public.donors (tenant_id, party_id, ministry_assignment_id, name, email, phone, type, frequency, location, status, total_given, last_gift_amount, score)
           values ('${id.TA}', '${id.pDA}', '${id.mA}', 'Partner', 'partner-${id.UM}@example.test', null, 'individual', 'monthly', 'Here', 'Active', 0, 0, 70)`,
          );

          expect(result.code).toBe("42501");

          const grants = await db.query(
            "select has_table_privilege('authenticated', 'public.donors', 'INSERT') ins, has_table_privilege('authenticated', 'public.donors', 'UPDATE') upd",
          );

          expect(grants.rows).toEqual([{ ins: false, upd: false }]);
        }));

      it("two first gifts of the same person through the dropped begin_donation_saga are 42883 and write no donor or Party (D-18, AL-2681 WP8b; at the base the second waited and the person kept one donor and one new Party)", () =>
        tx(db, async () => {
          await db.query(fixtureSql(id));
          const person = randomUUID();
          await db.query(
            "insert into auth.users (id, email) values ($1::uuid, 'acc2678-race-' || $1::text || '@example.test')",
            [person],
          );

          for (let i = 0; i < 2; i += 1) {
            await expect(
              failure(
                db,
                `select public.begin_donation_saga(p_tenant_id => '${id.TA}', p_profile_id => '${person}', p_actor_user_id => '${person}', p_amount => 100, p_idempotency_key => '${randomUUID()}')`,
              ),
            ).resolves.toBe("42883");
          }

          expect(
            (
              await db.query(
                "select count(*)::int n from public.donors where tenant_id = $1 and profile_id = $2",
                [id.TA, person],
              )
            ).rows,
          ).toEqual([{ n: 0 }]);
        }));
    });

    describe("one login per profile (W5-R3, D-76)", () => {
      it("the seeded chain holds no profile whose user_id differs from its id, and none without one", async () => {
        const r = await db.query(
          "select count(*) filter (where user_id is distinct from id) n, count(*) total from public.profiles",
        );

        expect(readColumn(r.rows[0], "n")).toBe("0");

        const column = await db.query(
          "select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'user_id'",
        );

        expect(column.rows).toEqual([{ is_nullable: "NO" }]);
      });

      it("the migration's preflight refuses a profile whose user_id names another login, with a count only, and rewrites nothing", () =>
        tx(db, async () => {
          const [a, b] = [randomUUID(), randomUUID()];
          await db.query("insert into auth.users (id) values ($1), ($2)", [
            a,
            b,
          ]);
          await db.query(
            "alter table public.profiles drop constraint profiles_user_id_matches_id",
          );
          await db.query("delete from public.profiles where id = $1", [b]);
          await db.query(
            "update public.profiles set user_id = $2 where id = $1",
            [a, b],
          );
          await db.query("savepoint planted");
          let error: ReturnType<typeof readPgFailure> = {};

          try {
            await db.query(preflight(SPINE, "identity-keys"));
          } catch (error_) {
            error = readPgFailure(error_);
          }

          await db.query("rollback to savepoint planted");
          expect(error.code).toBe("23514");
          expect(error.message).toMatch(
            /^preflight failed: 1 profiles name another login/,
          );
          expect(error.message).not.toContain(a);

          const row = await db.query(
            "select user_id from public.profiles where id = $1",
            [a],
          );

          expect(row.rows).toEqual([{ user_id: b }]);
        }));

      it("an insert that omits user_id gets user_id = id; a divergent insert or update is refused (23514)", () =>
        tx(db, async () => {
          const [a, b] = [randomUUID(), randomUUID()];
          await db.query("insert into auth.users (id) values ($1), ($2)", [
            a,
            b,
          ]);
          await db.query("delete from public.profiles where id = $1", [a]);

          const inserted = await db.query(
            "insert into public.profiles (id, email, role, tenant_id) values ($1::uuid, 'acc2678-' || $1::text || '@example.test', 'donor', '00000000-0000-0000-0000-000000000001') returning user_id",
            [a],
          );

          expect(inserted.rows).toEqual([{ user_id: a }]);
          await db.query(
            "delete from public.profiles where id = $1 or id = $2",
            [a, b],
          );
          await expect(
            failure(
              db,
              `insert into public.profiles (id, user_id, email) values ('${a}', '${b}', 'x-${a}@example.test')`,
            ),
          ).resolves.toBe("23514");
          await db.query(
            "insert into public.profiles (id, email) values ($1::uuid, 'y-' || $1::text || '@example.test')",
            [b],
          );
          await expect(
            failure(
              db,
              `update public.profiles set user_id = '${a}' where id = '${b}'`,
            ),
          ).resolves.toBe("23514");
        }));

      it("the own-profile policy admits its owner by user_id only, and authz.caller_profile_ids() stays as AL-2675 wrote it, its id branch naming the same row under the CHECK; another login reads nothing of it", () =>
        tx(db, async () => {
          await db.query(fixtureSql(id));

          const policy = await db.query(
            "select qual from pg_policies where schemaname = 'public' and tablename = 'profiles' and policyname = 'profiles select own authenticated'",
          );

          expect(policy.rows).toEqual([
            { qual: "(user_id = ( SELECT auth.uid() AS uid))" },
          ]);

          const helper = await db.query(
            "select prosrc from pg_proc where oid = 'authz.caller_profile_ids()'::regprocedure",
          );

          expect(readColumn(helper.rows[0], "prosrc")).toMatch(
            /p\.user_id = auth\.uid\(\) OR p\.id = auth\.uid\(\)/,
          );

          const helperRows = await queryAs(
            "authenticated",
            { sub: "UDA" },
            "select x::text as id from authz.caller_profile_ids() as x",
          );

          expect(helperRows.rows).toEqual([{ id: id.UDA }]);

          for (const column of ["id", "user_id"]) {
            const own = await queryAs(
              "authenticated",
              { sub: "UDA" },
              `select id from public.profiles where ${column} = '${id.UDA}'`,
            );

            expect(own.rows, column).toEqual([{ id: id.UDA }]);

            const other = await queryAs(
              "authenticated",
              { sub: "UD2" },
              `select id from public.profiles where ${column} = '${id.UDA}'`,
            );

            expect(other.code, `${column}: ${other.message}`).toBeNull();
            expect(other.rows, column).toEqual([]);
          }
        }));
    });

    describe("persons is gone (plan line 1011)", () => {
      it("no persons table, no person_id column and no person_id field policy remain, in the catalog or the manifest, which still pins the merged person-anchor file", async () => {
        const r = await db.query(`select to_regclass('public.persons') persons,
          (select count(*) from information_schema.columns where table_schema = 'public' and column_name = 'person_id') columns,
          (select count(*) from public.field_policies where field_key = 'person_id') policies`);

        expect(r.rows).toEqual([
          { persons: null, columns: "0", policies: "0" },
        ]);

        const manifest = readFileSync(
          "docs/security/field-policies/manifest.json",
          "utf-8",
        );

        expect(manifest).not.toContain("person_id");

        const parsed = readResponse(JSON.parse(manifest));

        expect(parsed.record_types).not.toHaveProperty("persons");
        expect(
          readResponseRows(parsed.pinned_sources).map((pin) => pin.path),
        ).toContain("supabase/migrations/20261025110000_person_anchor.sql");
      });

      it("the old statements on profiles and missionaries still run", () =>
        tx(db, async () => {
          await db.query(fixtureSql(id));
          expect(
            (await db.query("select * from public.profiles limit 1")).rows,
          ).toHaveLength(1);

          const own = await queryAs(
            "authenticated",
            caller(id, "UM", "mM", "TA"),
            "select id, profile_id from public.missionaries",
          );

          expect(own.rows).toEqual([{ id: id.mA, profile_id: id.UM }]);

          const profile = await queryAs(
            "authenticated",
            { sub: "UM" },
            "select * from public.profiles",
          );

          expect(profile.rows.map((row) => row.id)).toEqual([id.UM]);
        }));

      it("the drop's preflight refuses a persons row, with counts only, and drops nothing", () =>
        tx(db, async () => {
          await db.query(`create table public.persons (tenant_id uuid, id uuid);
          alter table public.missionaries add column person_id uuid;
          alter table public.profiles add column person_id uuid;
          insert into public.persons values (null, gen_random_uuid());`);
          await db.query("savepoint persons_preflight");

          const refused = await db
            .query(preflight(PERSONS, "persons-empty"))
            .then(() => null)
            .catch((error: unknown) => {
              const { code, message } = readPgFailure(error);

              return `${code} ${message}`;
            });

          await db.query("rollback to savepoint persons_preflight");
          expect(refused).toBe(
            "55000 preflight failed: 1 persons rows, 0 missionaries and 0 profiles name a person; nothing was dropped",
          );
        }));
    });
  },
);
