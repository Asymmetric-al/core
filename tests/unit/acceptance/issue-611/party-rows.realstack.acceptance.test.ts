import { describe, expect, it, test } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  caller,
  fixtureIds,
  fixtureSql,
  keepAs,
} from "../issue-2678/harness";
import {
  migrated,
  party,
  household,
  joinHousehold,
} from "../issue-570/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const empty = { kinds: [], orgTypes: [], lifecycleStatuses: [], tags: [] };

describe.skipIf(!ADMIN_URL)("AL-611 party lists", () => {
  const { db, rollback } = migrated();

  function seeded(
    run: (
      id: ReturnType<typeof fixtureIds>,
      staff: (sql: string) => Promise<unknown[]>,
    ) => Promise<void>,
  ) {
    return rollback(async () => {
      const id = fixtureIds();
      await db.query(fixtureSql(id));
      const as = keepAs(db, id);
      await run(id, async (sql) => {
        const result = await as(
          "authenticated",
          caller(id, "US", "mS", "TA"),
          sql,
        );

        expect(result.code, result.message).toBeNull();

        return result.rows;
      });
    });
  }

  it("isolates rows, literal search and facets by selected staff assignment even with a foreign tenant argument", () =>
    seeded(async (id, staff) => {
      await db.query(
        "update parties set tags=array['foreign-only'], lifecycle_status='deceased' where tenant_id=$1",
        [id.TB],
      );

      const read = (
        tenant: string,
      ) => `select (select count(*)::int from public.crm_party_rows('${tenant}')) n,
      (select count(*)::int from public.crm_party_rows('${tenant}','in B')) found,
      public.crm_party_facets('${tenant}',null,null) facets`;

      const nothing = [{ n: 0, found: 0, facets: empty }];
      await expect(staff(read(id.TA))).resolves.toEqual([
        {
          n: 5,
          found: 0,
          facets: {
            ...empty,
            kinds: ["person", null],
            lifecycleStatuses: ["active"],
          },
        },
      ]);
      await expect(staff(read(id.TB))).resolves.toEqual(nothing);
      const as = keepAs(db, id);
      const other = caller(id, "UBS", "mBS", "TB");
      await expect(
        as("authenticated", other, read(id.TB)),
      ).resolves.toMatchObject({
        code: null,
        rows: [
          {
            n: 2,
            found: 2,
            facets: {
              ...empty,
              kinds: ["person", null],
              lifecycleStatuses: ["deceased"],
              tags: ["foreign-only"],
            },
          },
        ],
      });
      await expect(
        as("authenticated", other, read(id.TA)),
      ).resolves.toMatchObject({ code: null, rows: nothing });

      for (const who of [
        caller(id, "UDA", "mDA", "TA"),
        caller(id, "UM", "mM", "TA"),
        caller(id, "US", "mS", "TB"),
        {},
      ]) {
        await expect(
          as("authenticated", who, read(id.TA)),
        ).resolves.toMatchObject({ code: null, rows: nothing });
      }

      await expect(as("anon", {}, read(id.TA))).resolves.toMatchObject({
        code: "42501",
      });
    }));

  it("orders and searches only shown names, withholding contact and tags with or without an alias", () =>
    seeded(async (id, staff) => {
      await db.query(
        `update parties set display_name='AAA Confidential',security_level='high_risk',
        public_alias='Zulu Alias',tags='{private-tag}' where id=$1`,
        [id.pMA],
      );
      await db.query(
        "alter table public.parties disable trigger parties_alias_check",
      );
      await db.query(
        `update parties set display_name='ZZZ Confidential',security_level='restricted',
        public_alias=null,tags='{private-tag}' where id=$1`,
        [id.pM2],
      );
      await db.query(
        "alter table public.parties enable trigger parties_alias_check",
      );
      await db.query(
        `insert into donors(tenant_id,party_id,email,phone,mobile,work_phone,location)
        select tenant_id,id,id||'@private.test','78901','78902','78903','Hidden town' from parties where id=any($1::uuid[])`,
        [[id.pMA, id.pM2]],
      );
      const rows = `public.crm_party_rows('${id.TA}'`;
      await expect(
        staff(
          `select party_id,display_name,email,phone,location,tags,is_worker,has_login from ${rows}) where is_worker order by display_name,party_id`,
        ),
      ).resolves.toEqual(
        [
          [id.pM2, "Name withheld"],
          [id.pMA, "Zulu Alias"],
        ].map(([party_id, display_name]) => ({
          party_id,
          display_name,
          email: null,
          phone: null,
          location: null,
          tags: null,
          is_worker: true,
          has_login: true,
        })),
      );

      for (const term of [
        "Confidential",
        "private.test",
        "78901",
        "78902",
        "78903",
        "Hidden town",
        "private-tag",
      ]) {
        await expect(
          staff(`select * from ${rows},'${term}')`),
        ).resolves.toEqual([]);
      }

      await expect(
        staff(`select party_id from ${rows},'Zulu Alias')`),
      ).resolves.toEqual([{ party_id: id.pMA }]);
      await expect(
        staff(
          `select public.crm_party_facets('${id.TA}','person',null) facets`,
        ),
      ).resolves.toEqual([
        {
          facets: {
            ...empty,
            kinds: ["person"],
            lifecycleStatuses: ["active"],
          },
        },
      ]);
    }));

  it("returns exactly the staff list fields and an inlined stable invoker plan", () =>
    seeded(async (id, staff) => {
      const query = `select * from public.crm_party_rows('${id.TA}') order by display_name,party_id limit 2`;
      const [row] = await staff(query);
      expect(Object.keys(row ?? {}).join(" ")).toBe(
        "tenant_id party_id party_kind org_type display_name lifecycle_status tags donor_id email phone location has_login is_worker household_party_id household_name member_count contact_count last_touch_at created_at",
      );
      const plan = await staff(`explain ${query}`);
      expect(JSON.stringify(plan)).not.toContain(
        "Function Scan on crm_party_rows",
      );
      expect(JSON.stringify(plan)).toContain("parties");
      expect(
        (
          await db.query(`select proname,prosecdef,provolatile,proconfig,proacl::text acl from pg_proc
        where pronamespace='public'::regnamespace and proname in ('crm_party_rows','crm_party_facets') order by proname`)
        ).rows,
      ).toEqual(
        ["crm_party_facets", "crm_party_rows"].map((proname) => ({
          proname,
          prosecdef: false,
          provolatile: "s",
          proconfig: null,
          acl: "{postgres=X/postgres,authenticated=X/postgres}",
        })),
      );
    }));

  it("uses the party lifecycle with merge before withdrawn import and scopes facets before the tag cap", () =>
    seeded(async (id, staff) => {
      for (const status of ["active", "archived", "inactive", "deceased"]) {
        await db.query(
          "update parties set lifecycle_status=$2,display_name=$2 where id=$1",
          [await party(db, "person", id.TA), status],
        );
      }

      const withdrawn = await party(db, "person", id.TA);
      const merged = await party(db, "person", id.TA);
      await db.query(
        "update parties set import_archived_at=now(), display_name='withdrawn' where id=any($1::uuid[])",
        [[withdrawn, merged]],
      );
      await db.query(
        "update parties set merged_into_party_id=$2,display_name='merged' where id=$1",
        [merged, withdrawn],
      );
      const org = await party(db, "org", id.TA);
      await db.query(
        "insert into org_profiles(tenant_id,id,org_type,legal_name) values ($1,$2,'church','Parish Council')",
        [id.TA, org],
      );
      await db.query("update parties set tags='{vestry,vestry}' where id=$1", [
        org,
      ]);
      await db.query(
        "update parties set tags=array(select 'a-'||i from generate_series(1,501) i) where id=$1",
        [id.pDA],
      );
      await expect(
        staff(
          `select display_name,lifecycle_status from public.crm_party_rows('${id.TA}') where party_kind='person' and not is_worker order by display_name`,
        ),
      ).resolves.toEqual(
        [
          "active",
          "archived",
          "deceased",
          "inactive",
          "merged",
          "withdrawn",
        ].map((display_name) => ({
          display_name,
          lifecycle_status:
            display_name === "withdrawn" ? "archived" : display_name,
        })),
      );
      await expect(
        staff(
          `select party_id from public.crm_party_rows('${id.TA}','Parish Council')`,
        ),
      ).resolves.toEqual([{ party_id: org }]);
      await expect(
        staff(
          `select public.crm_party_facets('${id.TA}','org','church') facets`,
        ),
      ).resolves.toEqual([
        {
          facets: {
            kinds: ["org"],
            orgTypes: ["church"],
            lifecycleStatuses: ["active"],
            tags: ["vestry"],
          },
        },
      ]);
      await expect(
        staff(
          `select public.crm_party_facets('${id.TA}','org','school') facets`,
        ),
      ).resolves.toEqual([{ facets: empty }]);
      await expect(
        staff(
          `select jsonb_array_length(public.crm_party_facets('${id.TA}',null,null)->'tags') n`,
        ),
      ).resolves.toEqual([{ n: 500 }]);
    }));

  it("projects open membership, masked household, contact counts, preferred phone and server timestamps", () =>
    seeded(async (id, staff) => {
      const home = await household(db, id.TA);
      const member = await party(db, "person", id.TA);
      const org = await party(db, "org", id.TA);
      await db.query(
        "update parties set security_level='restricted',public_alias='Safe family' where id=$1",
        [home],
      );
      await db.query(joinHousehold, [
        id.TA,
        home,
        member,
        "2020-01-01",
        null,
        null,
      ]);
      await db.query(joinHousehold, [
        id.TA,
        home,
        id.pMA,
        "2020-01-01",
        "2021-01-01",
        null,
      ]);
      await db.query(
        "insert into org_profiles(tenant_id,id,org_type) values($1,$2,'school')",
        [id.TA, org],
      );
      await db.query(
        "insert into org_contacts(tenant_id,org_party_id,contact_party_id,started_at,ended_at) values ($1,$2,$3,'2020-01-01',null),($1,$2,$4,'2020-01-01','2021-01-01')",
        [id.TA, org, member, id.pMA],
      );
      await db.query(
        "insert into donors(tenant_id,party_id,phone,mobile,work_phone,updated_at) values($1,$2,'  ','246','789','2099-01-01')",
        [id.TA, member],
      );
      const rows = `public.crm_party_rows('${id.TA}'`;
      await expect(
        staff(
          `select party_id,household_party_id, household_name,phone,has_login, last_touch_at='2099-01-01' as latest from ${rows},'246')`,
        ),
      ).resolves.toEqual([
        {
          party_id: member,
          household_party_id: home,
          household_name: "Safe family",
          phone: "246",
          has_login: false,
          latest: true,
        },
      ]);
      await expect(
        staff(
          `select member_count::int,contact_count::int from ${rows}) where party_kind in ('household','org') order by party_kind`,
        ),
      ).resolves.toEqual([
        { member_count: 1, contact_count: null },
        { member_count: null, contact_count: 1 },
      ]);
      await expect(
        staff(
          `select household_party_id,household_name from ${rows}) where party_id='${id.pMA}'`,
        ),
      ).resolves.toEqual([{ household_party_id: null, household_name: null }]);
    }));
});
