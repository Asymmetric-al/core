import { describe, expect, it, test } from "vitest";
import {
  sweepFixtureSql,
  sweepIds,
} from "../issue-2678/worker-name-sweep.fixture";
import { A, migrated } from "../issue-570/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  caller,
  fixtureIds,
  fixtureSql,
  keepAs,
} from "../issue-2678/harness";
import type { Ids } from "../issue-2678/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const readers = ["public.search_crm_records", "authz.crm_search_ids"];

function query(
  tenant: string,
  term: string,
  reader = "public.search_crm_records",
  limit = 20,
  recent?: string[],
) {
  const ids = recent
    ? `, ARRAY[${recent.map((id) => `'${id}'`).join(",")}]::uuid[]`
    : "";

  return `select * from ${reader}('${tenant}', '${term.replaceAll("'", "''")}', ${limit}${ids})`;
}

describe.skipIf(!ADMIN_URL)("AL-619 staff record search", () => {
  const { db, rollback } = migrated();

  function seeded(
    run: (
      id: Ids,
      search: (
        term: string,
        reader?: string,
        limit?: number,
        recent?: string[],
      ) => Promise<unknown[]>,
    ) => Promise<void>,
  ) {
    return rollback(async () => {
      const id = fixtureIds();
      await db.query(fixtureSql(id));
      const as = keepAs(db, id);
      await run(id, async (term, reader, limit, recent) => {
        const result = await as(
          "authenticated",
          caller(id, "US", "mS", "TA"),
          query(id.TA, term, reader, limit, recent),
        );

        expect(result.code, result.message).toBeNull();

        return result.rows;
      });
    });
  }

  it("lets every application writer execute the functions in indexes, checks and generated columns", async () => {
    const missing = await db.query(`
      with expressions(relation, classid, objid) as (
        select indrelid, 'pg_class'::regclass, indexrelid from pg_index
        union all
        select conrelid, 'pg_constraint'::regclass, oid from pg_constraint where contype='c'
        union all
        select adrelid, 'pg_attrdef'::regclass, d.oid from pg_attrdef d
          join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum
         where a.attgenerated <> ''
      )
      select distinct r.rolname, e.relation::regclass, d.refobjid::regprocedure
        from expressions e
        join pg_depend d using (classid, objid)
        cross join pg_roles r
       where e.relation in ('public.parties'::regclass, 'public.donors'::regclass)
         and d.refclassid='pg_proc'::regclass
         and not starts_with(r.rolname, 'pg_')
         and (has_table_privilege(r.oid, e.relation, 'INSERT, UPDATE')
              or has_any_column_privilege(r.oid, e.relation, 'INSERT, UPDATE'))
         and not has_function_privilege(r.oid, d.refobjid, 'EXECUTE')`);

    expect(missing.rows).toEqual([]);
  });

  it("maintains the name index when the server inserts and renames a party", () =>
    rollback(async () => {
      const party = crypto.randomUUID();
      await db.query("set local role service_role");
      await db.query(
        "insert into public.parties(id,tenant_id,display_name) values ($1,$2,'Index Probe Person')",
        [party, A],
      );

      const renamed = await db.query(
        "update public.parties set display_name='Renamed Person' where id=$1",
        [party],
      );

      expect(renamed.rowCount).toBe(1);
    }));

  it("maintains the indexes in the tenant command lane with and without a phone", () =>
    seeded(async (id) => {
      await db.query("set local role tenant_guard");
      await db.query("select tenant_guard.enter($1::uuid)", [id.TA]);

      for (const phone of [null, "555-1122"]) {
        const created = await db.query<{ party: string }>(
          "select public.donor_party_for_insert($1,null,'New Supporter',null) as party",
          [id.TA],
        );

        const party = created.rows[0]?.party;

        const renamed = await db.query(
          "update public.parties set display_name='Renamed Supporter' where id=$1",
          [party],
        );

        expect(renamed.rowCount).toBe(1);

        const donor = await db.query(
          "insert into public.donors(tenant_id,party_id,phone) values($1,$2,$3)",
          [id.TA, party, phone],
        );

        expect(donor.rowCount).toBe(1);
      }
    }));

  it("matches only the first nonblank phone, mobile or work number shown on the list", () =>
    seeded(async (id, search) => {
      for (const [phone, mobile, work, expected] of [
        [null, "773-1122", null, "7731122"],
        [null, null, "(773) 2233", "7732233"],
        [" \t\u00A0", "773 3344", null, "7733344"],
        ["773-4455", "773-5566", null, "7734455"],
      ] as const) {
        await db.query(
          "update donors set phone=$1,mobile=$2,work_phone=$3 where id=$4",
          [phone, mobile, work, id.dA],
        );
        await expect(search(expected)).resolves.toMatchObject([
          { party_id: id.pDA, matched_by: "phone" },
        ]);
      }

      await expect(search("7735566")).resolves.toEqual([]);
    }));

  it("accepts up to 100 Unicode code points after trimming in both readers", () =>
    seeded(async (id, search) => {
      const term = "𐐀".repeat(100);
      await db.query("update parties set display_name=$1 where id=$2", [
        `${term}a`,
        id.pDA,
      ]);

      for (const reader of readers) {
        await expect(search(`\uFEFF ${term}\t`, reader)).resolves.toMatchObject(
          [{ party_id: id.pDA }],
        );
        await expect(search(`${term}a`, reader)).resolves.toEqual([]);
      }
    }));

  it("never matches predecessors of a protected survivor by name or contact", () =>
    seeded(async (id, search) => {
      await db.query(
        "update parties set public_alias='Orchid Area',security_level='restricted' where id=$1",
        [id.pMA],
      );
      await db.query(
        "update parties set display_name='Predecessor',party_kind='person',party_kind_source='staff' where id in ($1,$2)",
        [id.pDA, id.pDC],
      );
      await db.query("update parties set merged_into_party_id=$1 where id=$2", [
        id.pDC,
        id.pDA,
      ]);
      await db.query("update parties set merged_into_party_id=$1 where id=$2", [
        id.pMA,
        id.pDC,
      ]);
      await db.query("update donors set phone='7738811' where id=$1", [id.dA]);

      for (const reader of readers) {
        for (const term of ["Predecessor", "7738811"]) {
          await expect(
            search(term, reader, 20, [id.pDA, id.pDC]),
          ).resolves.toEqual([]);
        }

        await expect(search("Orchid", reader)).resolves.toMatchObject([
          { party_id: id.pMA },
        ]);
      }
    }));

  it("binds both the lookup and final rows to the selected staff membership with CRM rights", () =>
    seeded(async (id, search) => {
      await db.query("update parties set display_name='Zanzibar' where id=$1", [
        id.pDAB,
      ]);
      await db.query(
        "update donors set phone='88112233',email='foreignonly@test.example' where id=$1",
        [id.dAB],
      );
      const as = keepAs(db, id);

      for (const reader of readers) {
        for (const term of ["Zanzibar", "88112233", "foreignonly"]) {
          await expect(search(term, reader)).resolves.toEqual([]);
          const foreign = query(id.TB, term, reader);
          await expect(
            as("authenticated", caller(id, "US", "mS", "TA"), foreign),
          ).resolves.toMatchObject({ code: null, rows: [] });
          await expect(
            as("authenticated", caller(id, "UBS", "mBS", "TB"), foreign),
          ).resolves.toMatchObject({
            code: null,
            rows: [{ party_id: id.pDAB }],
          });
        }

        const own = query(id.TA, "Donor A", reader);
        await expect(search("Donor A", reader)).resolves.toContainEqual(
          expect.objectContaining({ party_id: id.pDA }),
        );

        for (const who of [
          caller(id, "UDA", "mDA", "TA"),
          caller(id, "UM", "mM", "TA"),
          caller(id, "US", "mS", "TB"),
          {},
        ]) {
          await expect(as("authenticated", who, own)).resolves.toMatchObject({
            code: null,
            rows: [],
          });
        }

        await expect(as("anon", {}, own)).resolves.toMatchObject({
          code: "42501",
        });
      }

      await db.query(
        "update authz.memberships set is_active=false where id=$1",
        [id.mS],
      );

      for (const reader of readers) {
        await expect(search("Donor A", reader)).resolves.toEqual([]);
      }
    }));

  it("matches and ranks only the staff alias and never a protected name, email or phone", () =>
    seeded(async (id, search) => {
      await db.query(
        `update parties set display_name='Confidential', public_alias='Orchid Area',
        security_level=case when id=$1 then 'restricted' else 'high_risk' end where id in ($1,$2)`,
        [id.pMA, id.pM2],
      );
      await db.query(
        `insert into donors(tenant_id,party_id,email,phone) select tenant_id,id,id||'@hiddenmail.test','(987) 224-3377' from parties where id in ($1,$2)`,
        [id.pMA, id.pM2],
      );

      for (const reader of readers) {
        for (const term of [
          "confidential",
          "hiddenmail",
          "987224",
          "224-3377",
        ]) {
          await expect(search(term, reader)).resolves.toEqual([]);
        }

        await expect(search("orchid", reader)).resolves.toHaveLength(2);
      }

      await db.query(
        "update donors set updated_at=now()+interval '1 day' where party_id=$1",
        [id.pM2],
      );
      const before = await search("Orchid");
      await db.query(
        "update donors set email='orchid',updated_at=now()+interval '2 days' where party_id=$1",
        [id.pMA],
      );
      await db.query("update parties set display_name='Orchid' where id=$1", [
        id.pM2,
      ]);
      await expect(search("Orchid")).resolves.toEqual(before);
      expect(before).toEqual([
        expect.objectContaining({
          display_name: "Orchid Area",
          matched_by: "name",
        }),
        expect.objectContaining({
          display_name: "Orchid Area",
          matched_by: "name",
        }),
      ]);
      await db.query("alter table parties disable trigger parties_alias_check");
      await db.query("update parties set public_alias=null where id=$1", [
        id.pMA,
      ]);
      await db.query("alter table parties enable trigger parties_alias_check");
      await expect(search("withheld")).resolves.toEqual([]);
    }));

  it("keeps an anonymous gift and its note out of the results for non-finance staff", () =>
    rollback(async () => {
      const ids = sweepIds();
      const org = ids.A;

      await db.query(sweepFixtureSql(ids));
      await db.query("set local role tenant_guard");
      await db.query("select tenant_guard.enter($1::uuid)", [org.tenant]);
      await db.query(
        `insert into public.donations (tenant_id, legal_entity_id, payment_account_binding_id, provider_account_ref, livemode, amount, currency, is_anonymous)
       values ($1,$2,$3,$4,false,981234,'usd',true)`,
        [org.tenant, org.entity, org.binding, org.account],
      );

      await db.query("reset role");
      await db.query("select set_config('app.current_tenant_id','',true)");

      const note = await db.query(
        "update donations set notes='Anonymousword' where tenant_id=$1 and is_anonymous returning id",
        [org.tenant],
      );

      expect(note.rowCount).toBe(1);

      const as = keepAs(db, { staff: org.staff.development.user });

      const staff = {
        sub: "staff",
        headers: {
          "x-asym-tenant": org.tenant,
          "x-asym-assignment": org.staff.development.membership,
        },
      };

      await expect(
        as("authenticated", staff, query(org.tenant, "Staffname")),
      ).resolves.toMatchObject({
        code: null,
        rows: expect.arrayContaining([
          expect.objectContaining({ matched_by: "name" }),
        ]),
      });

      for (const term of ["Anonymousword", "981234"]) {
        await expect(
          as("authenticated", staff, query(org.tenant, term)),
        ).resolves.toMatchObject({ code: null, rows: [] });
      }
    }));

  it("returns just the record link, safe label and matched field, without snippets, care, notes or giving", () =>
    seeded(async (id, search) => {
      await db.query(
        "insert into member_care_private_notes(tenant_id,missionary_id,author_user_id,content) values($1,$2,$3,'Pastoralword')",
        [id.TA, id.mA, id.US],
      );
      await db.query("update donations set notes='Financeword' where id=$1", [
        id.gA,
      ]);
      await db.query(
        "update donors set notes='Contactword',email='somebody@orchard.test',phone='+1 222-333.4567' where id=$1",
        [id.dA],
      );

      for (const term of ["Pastoralword", "Financeword", "Contactword"]) {
        await expect(search(term)).resolves.toEqual([]);
      }

      for (const [term, matched_by] of [
        ["orchard", "email"],
        ["(222) 333 4567", "phone"],
      ] as const) {
        await expect(search(term)).resolves.toEqual([
          {
            party_id: id.pDA,
            donor_id: id.dA,
            worker_id: null,
            can_open_list: true,
            display_name: "Donor A",
            party_kind: null,
            org_type: null,
            lifecycle_status: "active",
            is_recent: false,
            matched_by,
          },
        ]);
      }
    }));

  it("refuses short terms in SQL and keeps literal punctuation, ordering, limits and one result per party", () =>
    seeded(async (id, search) => {
      await db.query(
        `update parties set display_name=case id when $1 then 'John' when $2 then 'John Doe' when $3 then 'Dear John' when $4 then 'John Doe' else 'Smith, Jr. (Bob) 100%_O''Malley' end,updated_at=case when id=$4 then now()+interval '1 day' else now()-interval '1 day' end where tenant_id=$5`,
        [id.pDA, id.pDC, id.pD2, id.pMA, id.TA],
      );
      await db.query(
        "update donors set email='john@test.example',updated_at=now()-interval '1 day' where id=$1",
        [id.dC],
      );

      for (const reader of readers) {
        for (const term of ["", " J ", "\u200CJ", "😀"]) {
          await expect(search(term, reader)).resolves.toEqual([]);
        }
      }

      await expect(search("John")).resolves.toMatchObject(
        [id.pDA, id.pMA, id.pDC, id.pD2].map((party_id) => ({ party_id })),
      );
      await expect(search("Jo", undefined, 1)).resolves.toMatchObject([
        { party_id: id.pMA },
      ]);
      await expect(search("jhon")).resolves.toContainEqual(
        expect.objectContaining({ party_id: id.pDA }),
      );
      await expect(search("Jr. (Bob) 100%_O'Malley")).resolves.toMatchObject([
        { party_id: id.pM2 },
      ]);
      await expect(search("Jr. (Bob) 100%%O'Malley")).resolves.toEqual([]);
      await expect(search("Smith, Jr. (Bob) 100%")).resolves.toMatchObject([
        { party_id: id.pM2 },
      ]);
    }));

  it("ranks each caller's matching recents before the limit without adding hidden or unrelated records", () =>
    seeded(async (id, search) => {
      const ids = Array.from({ length: 21 }, () =>
        crypto.randomUUID(),
      ).toSorted();

      await db.query(
        `insert into parties (tenant_id,id,display_name,updated_at,party_kind,party_kind_source)
         select $1, party_id, 'Equalfield', now(),'person','staff' from unnest($2::uuid[]) party_id`,
        [id.TA, ids],
      );
      const last = ids.slice(-1);
      const first = ids.slice(0, 19);
      const other = { ...id, mBS: crypto.randomUUID() };
      await db.query(
        `insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_active)
         values($1,$2,$3,'staff','development',true)`,
        [other.mBS, other.UBS, other.TA],
      );
      const second = keepAs(db, other);
      const sameTerm = (party_id: string) => ({ party_id });

      for (const reader of readers) {
        const initial = await search("Equalfield", reader);
        expect(initial).toMatchObject(ids.slice(0, 20).map(sameTerm));
        const promoted = await search("Equalfield", reader, 20, last);
        expect(promoted).toMatchObject([...last, ...first].map(sameTerm));
        await expect(
          search("Equalfield", reader, 20, [
            id.pDAB,
            crypto.randomUUID(),
            id.pDA,
          ]),
        ).resolves.toEqual(initial);
        const recent = ids.slice(18, 20).reverse();
        await expect(
          second(
            "authenticated",
            caller(other, "UBS", "mBS", "TA"),
            query(id.TA, "Equalfield", reader, 20, recent),
          ),
        ).resolves.toMatchObject({
          code: null,
          rows: [...recent, ...ids.slice(0, 18)].map(sameTerm),
        });
        await expect(search("Equalfield", reader, 20, ids)).resolves.toEqual(
          [],
        );
      }

      await db.query("update parties set merged_into_party_id=$1 where id=$2", [
        first[0],
        last[0],
      ]);
      await expect(search("Equalfield", undefined, 20, last)).resolves.toEqual(
        await search("Equalfield"),
      );
      await db.query(
        "update authz.memberships set is_active=false where id=$1",
        [id.mS],
      );
      await expect(search("Equalfield", undefined, 20, first)).resolves.toEqual(
        [],
      );
    }));

  it("keeps both kinds of archive behind active matches unless recent, and excludes merged rows", () =>
    seeded(async (id, search) => {
      await db.query(
        "update parties set display_name='Former colleague', merged_into_party_id=$1 where id=$2",
        [id.pMA, id.pM2],
      );
      await db.query(
        "update parties set lifecycle_status='archived' where id=$1",
        [id.pDA],
      );
      await db.query(
        "update parties set import_archived_at=now() where id=$1",
        [id.pDC],
      );
      await db.query("update donors set phone='55443322' where id in ($1,$2)", [
        id.dA,
        id.dC,
      ]);
      await expect(
        search("missionary", undefined, 20, [id.pM2]),
      ).resolves.toMatchObject([{ party_id: id.pMA }]);
      await expect(search("Former colleague")).resolves.toEqual([]);
      const archived = [id.pDA, id.pDC];
      const results = await search("donor");
      expect(results).toMatchObject([
        { party_id: id.pD2, lifecycle_status: "active" },
        { lifecycle_status: "archived" },
        { lifecycle_status: "archived" },
      ]);

      for (const party_id of archived) {
        for (const term of ["donor", "55443322"]) {
          const hit = { party_id, lifecycle_status: "archived" };
          await expect(search(term)).resolves.toContainEqual(
            expect.objectContaining(hit),
          );
          await expect(
            search(term, undefined, 1, [party_id]),
          ).resolves.toMatchObject([{ ...hit, is_recent: true }]);
        }
      }

      await db.query(
        "update parties set party_kind='person',party_kind_source='staff' where id in ($1,$2)",
        [id.pD2, id.pDC],
      );
      await db.query("update parties set merged_into_party_id=$1 where id=$2", [
        id.pD2,
        id.pDC,
      ]);
      await expect(
        search("55443322", undefined, 20, [id.pDC]),
      ).resolves.toMatchObject([{ party_id: id.pDA }]);
    }));

  it("finds archived protected workers by alias alone and never promotes a protected ID", () =>
    seeded(async (id, search) => {
      await db.query(
        `update parties set lifecycle_status='archived',display_name='Confidential',
         public_alias='Orchid Area',security_level='restricted' where id=$1`,
        [id.pMA],
      );
      await db.query(
        `insert into donors(tenant_id,party_id,email,phone) values ($1,$2,'orchid@hiddenmail.test','581234567')`,
        [id.TA, id.pMA],
      );
      await db.query(
        "update parties set display_name='Orchid Team' where id=$1",
        [id.pDA],
      );

      for (const reader of readers) {
        const before = await search("Orchid", reader);
        expect(before).toMatchObject([
          { party_id: id.pDA },
          { party_id: id.pMA },
        ]);
        await expect(search("Orchid", reader, 20, [id.pMA])).resolves.toEqual(
          before,
        );

        for (const term of ["Confidential", "hiddenmail", "581234567"]) {
          await expect(search(term, reader, 20, [id.pMA])).resolves.toEqual([]);
        }
      }

      await expect(search("Orchid Area")).resolves.toMatchObject([
        {
          party_id: id.pMA,
          display_name: "Orchid Area",
          donor_id: null,
          worker_id: id.mA,
          can_open_list: false,
          lifecycle_status: "archived",
          is_recent: false,
          matched_by: "name",
        },
      ]);
    }));

  it("requires the CRM capability in each reader even when the ID lookup yields a party", () =>
    seeded(async (id, search) => {
      await db.query(
        `create or replace function authz.assignment_capabilities(p_assignment_id uuid) returns text[] language sql stable parallel safe set search_path='' as $$ select '{}'::text[] $$`,
      );
      await expect(search("Donor", "authz.crm_search_ids")).resolves.toEqual(
        [],
      );
      await db.query(
        `create or replace function authz.crm_search_ids(p_tenant_id uuid, p_term text, p_limit integer, p_recent_ids uuid[] default '{}')
         returns table(party_id uuid,email_id uuid,phone_id uuid) language sql stable security definer set search_path='' as $$
         select '${id.pDA}'::uuid,null::uuid,null::uuid $$`,
      );
      await expect(
        search("Donor", "authz.crm_search_ids"),
      ).resolves.toHaveLength(1);
      await expect(search("Donor")).resolves.toEqual([]);
    }));

  it("caps both SQL readers at 50 and refuses even an exact or recent single letter", () =>
    seeded(async (id, search) => {
      await db.query(
        `insert into parties(tenant_id,display_name)
         select $1,'Larkfield' from generate_series(1,60)`,
        [id.TA],
      );
      await db.query(
        "update parties set display_name=case when id=$1 then 'J' else 'John' end where id in ($1,$2)",
        [id.pDA, id.pDC],
      );

      for (const reader of readers) {
        await expect(search("Larkfield", reader, 5000)).resolves.toHaveLength(
          50,
        );
        await expect(search("J", reader, 20, [id.pDC])).resolves.toEqual([]);
      }
    }));

  it("keeps active hits ahead of full archive pools and reserves exact contact matches", () =>
    seeded(async (id, search) => {
      await db.query(
        `with added as (insert into parties(tenant_id,display_name,lifecycle_status,import_archived_at,updated_at)
         select $1,'Oakwood',case when i between 2 and 150 then 'archived' else 'active' end,
                case when i=1 then now() end,
                case when i=1 then now()+interval '1 day' else now()-interval '1 day' end
           from generate_series(1,300) i
         returning tenant_id,id)
         insert into donors(tenant_id,party_id,email,phone,updated_at)
         select tenant_id,id,id||'oak@wood.co','188816399',now()-interval '1 day' from added`,
        [id.TA],
      );
      await db.query(
        `with added as (insert into parties(tenant_id,display_name) values ($1,'Oakwood') returning tenant_id,id)
         insert into donors(tenant_id,party_id,email,phone)
         select tenant_id,id,'oak@wood.co','88816399' from added`,
        [id.TA],
      );

      const exact = await db.query(
        "select party_id from donors where tenant_id=$1 and email='oak@wood.co'",
        [id.TA],
      );

      for (const term of ["Oakwood", "Oakwo", "kwo", "wood.co", "88163"]) {
        expect
          .soft(await search(term), term)
          .toMatchObject(
            Array.from({ length: 20 }, () => ({ lifecycle_status: "active" })),
          );
      }

      for (const term of ["oak@wood.co", "88816399"]) {
        expect
          .soft(await search(term, undefined, 1), term)
          .toMatchObject(exact.rows);
      }
    }));

  it("orders exact contacts, name starts, word starts, literal parts and similar spellings", () =>
    seeded(async (id, search) => {
      await db.query(
        `update parties set display_name=case id when $1 then 'Supergwendolynson' when $2 then 'Gwendolxn' when $3 then 'Dear Gwendolyn' when $4 then 'Gwendolyn Taylor' else 'Gwendolyn West' end,
         updated_at=case id when $2 then now()+interval '1 day' else now()-interval '1 day' end where tenant_id=$5`,
        [id.pDA, id.pDC, id.pD2, id.pMA, id.TA],
      );
      await db.query(
        "update donors set updated_at=now()-interval '1 day' where tenant_id=$1",
        [id.TA],
      );
      await db.query("update donors set email='gwendolyn' where id=$1", [
        id.dC,
      ]);
      await expect(search("Gwendolyn")).resolves.toMatchObject([
        { party_id: id.pDC, matched_by: "email" },
        { display_name: expect.stringMatching(/^Gwendolyn /) },
        { display_name: expect.stringMatching(/^Gwendolyn /) },
        { party_id: id.pD2 },
        { party_id: id.pDA },
      ]);
      await db.query("update donors set email='alpha@ex.co' where id=$1", [
        id.dC,
      ]);
      await expect(search("Gwendolyn")).resolves.toMatchObject([
        { display_name: expect.stringMatching(/^Gwendolyn /) },
        { display_name: expect.stringMatching(/^Gwendolyn /) },
        { party_id: id.pD2 },
        { party_id: id.pDA },
        { party_id: id.pDC },
      ]);
      await db.query(
        "update parties set display_name='alpha@ex.co team' where id in ($1,$2)",
        [id.pDC, id.pD2],
      );
      await expect(search("alpha@ex.co", undefined, 1)).resolves.toMatchObject([
        { party_id: id.pDC, matched_by: "email" },
      ]);
    }));

  it("finds reordered, hyphenated and misspelled multiword names", () =>
    seeded(async (id, search) => {
      for (const [name, term] of [
        ["Jane Doe", "Doe, Jane"],
        ["Doe, Jane", "Jane Doe"],
        ["Jane Doe", "Doe Jane"],
        ["Anne-Marie Laurent", "Anne Marie"],
        ["Anne Marie Laurent", "Anne-Marie"],
        ["Jane Miller", "Jane Miler"],
      ] as const) {
        await db.query("update parties set display_name=$1 where id=$2", [
          name,
          id.pDA,
        ]);
        expect
          .soft(await search(term), term)
          .toContainEqual(expect.objectContaining({ party_id: id.pDA }));
      }
    }));

  it("ranks reordered multiword names first ahead of more than 150 newer people with the same surname", () =>
    seeded(async (id, search) => {
      await db.query(
        `insert into parties(tenant_id,display_name,party_kind,party_kind_source,updated_at)
         select $1,'Maria Hoffmann','person','staff',now()+interval '1 day' from generate_series(1,160)`,
        [id.TA],
      );
      const target = crypto.randomUUID();
      const hidden = crypto.randomUUID();
      const aliased = crypto.randomUUID();
      await db.query(
        `insert into parties(id,tenant_id,display_name,public_alias,security_level,party_kind,party_kind_source,updated_at)
         values ($1,$4,'John Hoffmann',null,'standard','person','staff',now()-interval '1 day'),
                ($2,$4,'John Hoffmann','Coastal Worker','restricted','person','staff',now()+interval '2 days'),
                ($3,$4,'Hidden Person','Clementine Hoffmann','restricted','person','staff',now()-interval '1 day')`,
        [target, hidden, aliased, id.TA],
      );

      for (const term of ["Hoffmann, John", "Hoffmann John"]) {
        const hits = await search(term);
        expect(hits[0], term).toMatchObject({ party_id: target });
        expect(hits, term).not.toContainEqual(
          expect.objectContaining({ party_id: hidden }),
        );
      }

      for (const term of ["Hoffmann, Clementine", "Hoffmann Clementine"]) {
        const hits = await search(term);
        expect(hits[0], term).toMatchObject({
          party_id: aliased,
          display_name: "Clementine Hoffmann",
        });
      }

      await expect(search("Person, Hidden")).resolves.toEqual([]);
      await expect(search("Hoffmann, Hidden")).resolves.not.toContainEqual(
        expect.objectContaining({ party_id: aliased }),
      );
    }));

  it("orders similar spellings by word similarity ahead of newer changes, using aliases for protected people", () =>
    seeded(async (id, search) => {
      await db.query(
        `insert into parties(tenant_id,display_name,party_kind,party_kind_source,updated_at)
         select $1::uuid,'Maria Hoffmann','person','staff',now()+interval '1 day' from generate_series(1,160)
         union all
         select $1::uuid,'Gwen Hoffmann','person','staff',now()+interval '1 day' from generate_series(1,5)
         union all
         select $1::uuid,'Clem Hoffmann','person','staff',now()+interval '1 day' from generate_series(1,5)`,
        [id.TA],
      );
      const target = crypto.randomUUID();
      const aliased = crypto.randomUUID();
      const hidden = crypto.randomUUID();
      await db.query(
        `insert into parties(id,tenant_id,display_name,public_alias,security_level,party_kind,party_kind_source,updated_at)
         values ($1,$4,'Gwendolyn Hoffmann',null,'standard','person','staff',now()-interval '1 day'),
                ($2,$4,'Secret Person','Clementine Hoffmann','restricted','person','staff',now()-interval '1 day'),
                ($3,$4,'Gwendolyn Hoffmann','Gwen Hoffmann','high_risk','person','staff',now()+interval '2 days')`,
        [target, aliased, hidden, id.TA],
      );

      const hits = await search("Gwendlyn Hoffmann");
      expect(hits[0]).toMatchObject({ party_id: target });

      const aliasHits = await search("Clemntine Hoffmann");
      expect(aliasHits[0]).toMatchObject({
        party_id: aliased,
        display_name: "Clementine Hoffmann",
      });

      await db.query(
        "update parties set display_name='Gwendlyn Hoffmann',updated_at=now()+interval '3 days' where id=$1",
        [hidden],
      );
      await expect(search("Gwendlyn Hoffmann")).resolves.toEqual(hits);
    }));

  it("reserves word-start matches ahead of more than 128 newer substring matches", () =>
    seeded(async (id, search) => {
      await db.query(
        `insert into parties(tenant_id,display_name,party_kind,party_kind_source,updated_at)
         select $1,'Alphaquillson','person','staff',now()+interval '1 day' from generate_series(1,140)`,
        [id.TA],
      );
      const wordStart = crypto.randomUUID();
      await db.query(
        `insert into parties(id,tenant_id,display_name,party_kind,party_kind_source,updated_at)
         values ($1,$2,'North Quill','person','staff',now()-interval '1 day')`,
        [wordStart, id.TA],
      );

      const hits = await search("Quill");
      expect(hits[0]).toMatchObject({ party_id: wordStart });
    }));

  it("does not apply fuzzy matching to four-letter terms", () =>
    seeded(async (id, search) => {
      await db.query("update parties set display_name='Mark' where id=$1", [
        id.pDA,
      ]);

      for (const reader of readers) {
        await expect(search("Marq", reader)).resolves.toEqual([]);
      }
    }));

  it("skips longer terms without trigrams but keeps pairs and mixed terms", () =>
    seeded(async (id, search) => {
      await db.query("update parties set display_name=$1 where id=$2", [
        "... --- %%__(()),, 😀😀😀 a b 1-2 o'b a..",
        id.pDA,
      ]);

      for (const reader of readers) {
        for (const term of ["...", "---", "%%__(()),,", "😀😀😀"]) {
          expect.soft(await search(term, reader), term).toEqual([]);
        }

        for (const term of ["..", "a b", "1-2", "o'b", "a.."]) {
          await expect(search(term, reader)).resolves.toContainEqual(
            expect.objectContaining({ party_id: id.pDA }),
          );
        }
      }
    }));

  it("bounds work on long writes and searches only the displayed prefixes", () =>
    seeded(async (id, search) => {
      await db.query("set local statement_timeout='2s'");
      const party = crypto.randomUUID();
      await db.query(
        "insert into parties(id,tenant_id,display_name) values ($1,$2,repeat('a',90000))",
        [party, id.TA],
      );
      await db.query(
        "update parties set display_name='Longwood'||repeat('b',89992)||'Tailmarker' where id=$1",
        [party],
      );
      await db.query(
        "update donors set email=repeat('c',320)||'Tailmarker',phone=repeat('9',60)||'1234567' where id=$1",
        [id.dA],
      );
      await expect(search("Longwood")).resolves.toMatchObject([
        { display_name: `Longwood${"b".repeat(192)}` },
      ]);

      for (const term of ["Tailmarker", "1234567"]) {
        await expect(
          search(term, undefined, 20, [party, id.pDA]),
        ).resolves.toEqual([]);
      }
    }));
});
