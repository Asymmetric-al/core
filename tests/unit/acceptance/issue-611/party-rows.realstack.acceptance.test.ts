import { randomUUID } from "node:crypto";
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
  denied,
  party,
  household,
  joinHousehold,
} from "../issue-570/harness";

import { readColumn, readText } from "../../../fixtures/pg-results";
import {
  encodePartyCursor,
  parsePartyQuery,
} from "../../../../packages/api/src/admin/crm/parties/query";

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

  it("matches at most 100 search characters in direct calls", () =>
    seeded(async (id, staff) => {
      await db.query(
        "update parties set display_name=repeat('n',101) where id=$1",
        [id.pDA],
      );

      const read = (length: number) =>
        staff(
          `select party_id from public.crm_party_rows('${id.TA}',repeat('n',${length}))`,
        );

      await expect(read(100)).resolves.toEqual([{ party_id: id.pDA }]);
      await expect(read(101)).resolves.toEqual([]);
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
        select tenant_id,id,id||'@private.test',null,'78902',null,'Hidden town' from parties where id=any($1::uuid[])`,
        [[id.pMA, id.pM2]],
      );
      const rows = `public.crm_party_rows('${id.TA}'`;
      await expect(
        staff(
          `select party_id,display_name,email,phone,location,tags,is_worker,worker_id,has_login from ${rows}) where is_worker order by display_name,party_id`,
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
          worker_id: party_id === id.pMA ? id.mA : id.m2,
          has_login: true,
        })),
      );

      for (const term of [
        "Confidential",
        "private.test",
        "78901",
        "78902",
        "78-902",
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
      const page = await staff(query);
      const [row] = page;
      expect(Object.keys(row ?? {}).join(" ")).toBe(
        "tenant_id party_id party_kind org_type display_name lifecycle_status tags donor_id email phone location has_login is_worker worker_id household_party_id household_name member_count contact_count last_touch_at created_at",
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
      const survivor = await party(db, "person", id.TA);
      await db.query(
        "update parties set import_archived_at=now(), display_name='withdrawn' where id=any($1::uuid[])",
        [[withdrawn, merged]],
      );
      await db.query(
        "update parties set merged_into_party_id=$2,display_name='merged' where id=$1",
        [merged, survivor],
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
          `select display_name,lifecycle_status from public.crm_party_rows('${id.TA}') where party_kind='person' and not is_worker and party_id<>'${survivor}' order by display_name`,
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

  it.each([
    ["standard", null, true],
    ["sensitive", null, true],
    ["restricted", "First alias", false],
    ["restricted", null, false],
    ["high_risk", "Second alias", false],
    ["high_risk", null, false],
  ] as const)(
    "links donors only for visible names at %s with alias %s in both tenants and plans",
    (level, alias, visible) =>
      rollback(async () => {
        const id = fixtureIds();
        await db.query(fixtureSql(id));
        const as = keepAs(db, id);

        for (const [tenant, claims, worker, assignment] of [
          [id.TA, caller(id, "US", "mS", "TA"), id.pMA, id.mA],
          [id.TB, caller(id, "UBS", "mBS", "TB"), id.pMB, id.mB],
        ] as const) {
          const source = await party(db, "person", tenant);
          const survivor = await party(db, "person", tenant);
          const sourceDonor = randomUUID();
          const workerDonor = randomUUID();
          await db.query(
            `insert into donors(tenant_id,id,party_id,email) values
             ($1,$2,$3,'source@unit.test'), ($1,$4,$5,'worker@unit.test')`,
            [tenant, sourceDonor, source, workerDonor, worker],
          );
          await db.query(
            "update parties set merged_into_party_id=$2 where id=$1",
            [source, worker],
          );

          for (const target of [null, survivor]) {
            await db.query(
              "alter table public.parties disable trigger parties_alias_check",
            );
            await db.query(
              "update parties set security_level=$2,public_alias=$3,merged_into_party_id=$4 where id=$1",
              [worker, level, alias, target],
            );
            await db.query(
              "alter table public.parties enable trigger parties_alias_check",
            );

            for (const join of [false, true]) {
              const result = await as(
                "authenticated",
                claims,
                `select party_id,donor_id,worker_id from public.crm_party_rows('${tenant}',null,${join})
                 where party_id in ('${source}','${worker}') order by is_worker`,
              );

              expect(result.code, result.message).toBeNull();
              expect(result.rows).toEqual([
                {
                  party_id: source,
                  donor_id: visible ? sourceDonor : null,
                  worker_id: null,
                },
                {
                  party_id: worker,
                  donor_id: visible ? workerDonor : null,
                  worker_id: assignment,
                },
              ]);
            }
          }
        }
      }),
  );

  it("returns identical rows and touch order with both plans in each selected tenant", () =>
    rollback(async () => {
      const id = fixtureIds();
      await db.query(fixtureSql(id));
      const other = id.TB;
      const source = await party(db, "person", id.TA);
      await db.query(
        "update parties set updated_at='2020-01-01' where tenant_id=any($1::uuid[])",
        [[id.TA, other]],
      );
      await db.query(
        "update donors set updated_at=null where tenant_id=any($1::uuid[])",
        [[id.TA, other]],
      );
      await db.query("update donors set updated_at='2022-01-01' where id=$1", [
        id.dA,
      ]);
      await db.query("update donors set updated_at='2099-01-01' where id=$1", [
        id.dAB,
      ]);
      await db.query(
        "update parties set updated_at='2023-01-01', public_alias='Alias', security_level='restricted' where id=$1",
        [id.pMA],
      );
      await db.query(
        "update parties set merged_into_party_id=$2,updated_at='2021-01-01' where id=$1",
        [source, id.pMA],
      );
      await denied(
        db,
        "23502",
        "update parties set updated_at=null where id=$1",
        [id.pM2],
      );
      const as = keepAs(db, id);

      for (const [tenant, claims, first, year] of [
        [id.TA, caller(id, "US", "mS", "TA"), id.pMA, 2023],
        [id.TB, caller(id, "UBS", "mBS", "TB"), id.pDAB, 2099],
      ] as const) {
        const read = (join: boolean) =>
          as(
            "authenticated",
            claims,
            `select *,extract(year from last_touch_at)::int y from public.crm_party_rows('${tenant}',null,${join}) order by last_touch_at desc,party_id desc`,
          );

        const probes = await read(false);
        const joined = await read(true);
        expect(probes.code, probes.message).toBeNull();
        expect(joined.code, joined.message).toBeNull();
        expect(joined.rows).toEqual(probes.rows);
        expect(joined.rows[0]).toMatchObject({ party_id: first, y: year });
        expect(joined.rows.every((row) => row.tenant_id === tenant)).toBe(true);
      }

      const local = await as(
        "authenticated",
        caller(id, "US", "mS", "TA"),
        `select party_id,extract(year from last_touch_at)::int y from public.crm_party_rows('${id.TA}')`,
      );

      expect(local.rows).toEqual(
        expect.arrayContaining([
          { party_id: id.pDA, y: 2022 },
          { party_id: source, y: 2021 },
          { party_id: id.pM2, y: 2020 },
          { party_id: id.pDC, y: 2020 },
        ]),
      );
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
      const viaJoin = await staff(`select * from ${rows},'(246)',true)`);
      await expect(
        staff(`select * from ${rows},'(246)',false)`),
      ).resolves.toEqual(viaJoin);
      await expect(
        staff(
          `select party_id,household_party_id, household_name,phone,has_login, last_touch_at='2099-01-01' as latest from ${rows},'(246)')`,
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

  it.each([
    ["restricted", "First alias"],
    ["restricted", null],
    ["high_risk", "Second alias"],
    ["high_risk", null],
  ])(
    "hides household ties for %s with alias %s on both sides and in search",
    (level, alias) =>
      seeded(async (id, staff) => {
        const home = await household(db, id.TA);
        const partner = await party(db, "person", id.TA);
        await db.query(
          "update parties set display_name='Maple family',tags='{home}' where id=$1",
          [home],
        );
        await db.query(
          "alter table public.parties disable trigger parties_alias_check",
        );
        await db.query(
          "update parties set display_name='Maple family worker',security_level=$2,public_alias=$3,tags='{hidden}' where id=$1",
          [id.pMA, level, alias],
        );
        await db.query(
          "alter table public.parties enable trigger parties_alias_check",
        );

        for (const member of [id.pMA, partner]) {
          await db.query(joinHousehold, [
            id.TA,
            home,
            member,
            "2020-01-01",
            null,
            null,
          ]);
        }

        const rows = `public.crm_party_rows('${id.TA}'`;

        const fields =
          "party_id,display_name,household_party_id,household_name,member_count::int";

        const noHome = { household_party_id: null, household_name: null };

        const visibleHome = {
          party_id: home,
          display_name: "Maple family",
          ...noHome,
          member_count: 1,
        };

        await expect(
          staff(`select ${fields} from ${rows}) where party_id='${id.pMA}'`),
        ).resolves.toEqual([
          {
            party_id: id.pMA,
            display_name: alias ?? "Name withheld",
            ...noHome,
            member_count: null,
          },
        ]);
        await expect(
          staff(
            `select household_party_id,household_name from ${rows}) where party_id='${partner}'`,
          ),
        ).resolves.toEqual([
          { household_party_id: home, household_name: "Maple family" },
        ]);
        await expect(
          staff(`select ${fields} from ${rows}) where party_kind='household'`),
        ).resolves.toEqual([visibleHome]);
        await expect(
          staff(`select ${fields} from ${rows},'Maple family')`),
        ).resolves.toEqual([visibleHome]);
        await expect(
          staff(
            `select public.crm_party_facets('${id.TA}',null,null)->'tags' tags`,
          ),
        ).resolves.toEqual([{ tags: ["home"] }]);
      }),
  );

  it.each(["standard", "sensitive", "restricted", "high_risk"])(
    "follows each step of a merge whose last level is %s",
    (level) =>
      seeded(async (id, staff) => {
        const a = await party(db, "person", id.TA);
        const b = await party(db, "person", id.TA);
        const c = await party(db, "person", id.TA);
        const home = await household(db, id.TA);
        await db.query(joinHousehold, [
          id.TA,
          home,
          a,
          "2020-01-01",
          null,
          null,
        ]);
        await db.query(
          "update parties set display_name='Duplicate one', public_alias='First alias',tags='{lost}' where id=$1",
          [a],
        );
        await db.query(
          "update parties set display_name='Duplicate two',tags='{lost}' where id=$1",
          [b],
        );
        await db.query(
          "update parties set security_level=$2, public_alias='Survivor alias' where id=$1",
          [c, level],
        );
        await db.query(
          "insert into donors(tenant_id,party_id,email,phone,location) values ($1,$2,'duplicate@unit.test','73920','Town')",
          [id.TA, a],
        );
        await db.query(
          "update parties set merged_into_party_id=$2 where id=$1",
          [a, b],
        );
        await db.query(
          "update parties set merged_into_party_id=$2 where id=$1",
          [b, c],
        );
        const rows = `public.crm_party_rows('${id.TA}'`;
        const hidden = level === "restricted" || level === "high_risk";
        const readA = `select display_name,email,phone,location,tags,household_party_id,household_name from ${rows}) where party_id='${a}'`;

        const withheld = {
          display_name: "First alias",
          email: null,
          phone: null,
          location: null,
          tags: null,
          household_party_id: null,
          household_name: null,
        };

        await expect(staff(readA)).resolves.toEqual([
          hidden
            ? withheld
            : {
                display_name: "Duplicate one",
                email: "duplicate@unit.test",
                phone: "73920",
                location: "Town",
                tags: ["lost"],
                household_party_id: home,
                household_name: "Church Ministry",
              },
        ]);
        await expect(
          staff(`select display_name from ${rows}) where party_id='${b}'`),
        ).resolves.toEqual([
          { display_name: hidden ? "Name withheld" : "Duplicate two" },
        ]);
        await expect(
          staff(
            `select member_count::int from ${rows}) where party_id='${home}'`,
          ),
        ).resolves.toEqual([{ member_count: hidden ? 0 : 1 }]);

        for (const term of ["Duplicate one", "duplicate@unit.test", "73920"]) {
          await expect(
            staff(`select party_id from ${rows},'${term}')`),
          ).resolves.toEqual(hidden ? [] : [{ party_id: a }]);
        }

        await expect(
          staff(`select party_id from ${rows},'First alias')`),
        ).resolves.toEqual(hidden ? [{ party_id: a }] : []);
        await expect(
          staff(
            `select public.crm_party_facets('${id.TA}','person',null)->'tags' tags`,
          ),
        ).resolves.toEqual([{ tags: hidden ? [] : ["lost"] }]);
        await db.query(
          "update parties set security_level='restricted', public_alias='Middle alias' where id=$1",
          [b],
        );
        await expect(staff(readA)).resolves.toEqual([withheld]);

        const d = await party(db, "person", id.TA);
        await db.query(
          "update parties set merged_into_party_id=$2 where id=$1",
          [c, d],
        );
        await expect(staff(readA)).resolves.toEqual([withheld]);
      }),
  );

  it("shows the original household alias on a member after a merge into a protected household", () =>
    seeded(async (id, staff) => {
      const home = await household(db, id.TA);
      const survivor = await household(db, id.TA);
      const member = await party(db, "person", id.TA);
      await db.query(joinHousehold, [
        id.TA,
        home,
        member,
        "2020-01-01",
        null,
        null,
      ]);
      await db.query(
        "update parties set security_level='restricted', public_alias='Survivor alias' where id=$1",
        [survivor],
      );
      await db.query(
        "update parties set display_name='Maple family', public_alias='Home alias', merged_into_party_id=$2 where id=$1",
        [home, survivor],
      );
      await expect(
        staff(
          `select household_party_id,household_name from public.crm_party_rows('${id.TA}') where party_id='${member}'`,
        ),
      ).resolves.toEqual([
        { household_party_id: home, household_name: "Home alias" },
      ]);
    }));

  it("includes null organization type only for an untyped organization in scope", () =>
    seeded(async (id, staff) => {
      const types = (kind: string) =>
        staff(
          `select public.crm_party_facets('${id.TA}',${kind},null)->'orgTypes' types`,
        );

      await household(db, id.TA);
      await expect(types("null")).resolves.toEqual([{ types: [] }]);
      await party(db, "org", id.TA);
      await expect(types("null")).resolves.toEqual([{ types: [null] }]);
      await expect(types("'org'")).resolves.toEqual([{ types: [null] }]);
      await expect(types("'person'")).resolves.toEqual([{ types: [] }]);
    }));

  it("keeps a protected organization's legal name out of search", () =>
    seeded(async (id, staff) => {
      const org = await party(db, "org", id.TA);
      await db.query(
        "insert into org_profiles(tenant_id,id,org_type,legal_name) values($1,$2,'church','Hidden Legal Label')",
        [id.TA, org],
      );
      await db.query(
        "update parties set security_level='high_risk',public_alias='Public label' where id=$1",
        [org],
      );
      await expect(
        staff(
          `select party_id from public.crm_party_rows('${id.TA}','Hidden Legal Label')`,
        ),
      ).resolves.toEqual([]);
      await expect(
        staff(
          `select party_id from public.crm_party_rows('${id.TA}','Public label')`,
        ),
      ).resolves.toEqual([{ party_id: org }]);
    }));

  it("keeps sensitive contact details and tags visible", () =>
    seeded(async (id, staff) => {
      await db.query(
        "update parties set security_level='sensitive',tags='{open}' where id=$1",
        [id.pMA],
      );
      await db.query(
        "insert into donors(tenant_id,party_id,email,phone,location) values ($1,$2,'shown@unit.test','42988','Village')",
        [id.TA, id.pMA],
      );
      await expect(
        staff(
          `select email,phone,location,tags from public.crm_party_rows('${id.TA}','shown@unit.test')`,
        ),
      ).resolves.toEqual([
        {
          email: "shown@unit.test",
          phone: "42988",
          location: "Village",
          tags: ["open"],
        },
      ]);
    }));

  it("keeps rows, facets, counts and filtered pages independent of sealed care cases and private notes", () =>
    seeded(async (id, staff) => {
      const home = await household(db, id.TA);
      const org = await party(db, "org", id.TA);

      await db.query(
        "insert into org_profiles(tenant_id,id,org_type) values($1,$2,'school')",
        [id.TA, org],
      );
      await db.query(
        "insert into org_contacts(tenant_id,org_party_id,contact_party_id,started_at) values ($1,$2,$3,now())",
        [id.TA, org, id.pMA],
      );
      await db.query(joinHousehold, [
        id.TA,
        home,
        id.pM2,
        "2020-01-01",
        null,
        null,
      ]);
      await db.query(
        "update parties set security_level='restricted',public_alias='00 Public' where id=$1",
        [id.pMA],
      );

      const source = `public.crm_party_rows('${id.TA}')`;
      const filtered = `select * from ${source} where has_login`;
      const order = "order by display_name,party_id limit 2";

      async function snapshot(care: boolean) {
        await db.query(
          "update authz.memberships set staff_role=$1 where id=$2",
          [care ? "member_care" : "development", id.mS],
        );
        await expect(
          staff(
            "select authz.assignment_holds('admin.crm.manage') crm,authz.assignment_holds('care.access') care",
          ),
        ).resolves.toEqual([{ crm: true, care }]);

        const rows = await staff(`select * from ${source} order by party_id`);

        const facets = await staff(
          `select public.crm_party_facets('${id.TA}',null,null) facets`,
        );

        const counts =
          await staff(`select count(*)::int total,count(*) filter (where has_login)::int filtered,
            sum(member_count)::int members,sum(contact_count)::int contacts from ${source}`);

        expect(counts).toEqual([
          { total: 7, filtered: 5, members: 1, contacts: 1 },
        ]);

        const first = await staff(`${filtered} ${order}`);
        expect(first[0]).toMatchObject({
          party_id: id.pMA,
          display_name: "00 Public",
        });

        const after = encodePartyCursor(
          "all",
          { field: "name", dir: "asc" },
          readText(readColumn(first[1], "party_id")),
          readText(readColumn(first[1], "display_name")),
        );

        const { cursor } = parsePartyQuery(new URLSearchParams({ after }));
        const value = db.escapeLiteral(readText(cursor?.value));
        const key = db.escapeLiteral(readText(cursor?.id));

        const next = await staff(
          `${filtered} and (display_name,party_id) > (${value},${key}) ${order}`,
        );

        expect(next).toHaveLength(2);

        return { rows, facets, counts, first, after, next };
      }

      const before = await snapshot(false);
      await expect(snapshot(true)).resolves.toEqual(before);
      await expect(
        db.query(
          "insert into private.sealed_care_cases(tenant_id,missionary_id,created_by,request_id,purpose) values ($1,$2,$3,gen_random_uuid(),'Confidential case')",
          [id.TA, id.mA, id.US],
        ),
      ).resolves.toMatchObject({ rowCount: 1 });
      await expect(
        db.query(
          "insert into public.member_care_private_notes(tenant_id,missionary_id,author_user_id,content) values ($1,$2,$3,'Confidential note')",
          [id.TA, id.mA, id.US],
        ),
      ).resolves.toMatchObject({ rowCount: 1 });
      await expect(snapshot(false)).resolves.toEqual(before);
      await expect(snapshot(true)).resolves.toEqual(before);
    }));

  it("requires the CRM capability in SQL for both reads", () =>
    seeded(async (id, staff) => {
      await db.query(
        `create or replace function authz.assignment_capabilities(p_assignment_id uuid) returns text[] language sql stable parallel safe set search_path='' as $$ select '{}'::text[] $$`,
      );
      await expect(
        staff(
          `select authz.assignment_is('staff') staff,authz.assignment_holds('admin.crm.manage') crm`,
        ),
      ).resolves.toEqual([{ staff: true, crm: false }]);
      await expect(
        staff(`select * from public.crm_party_rows('${id.TA}')`),
      ).resolves.toEqual([]);
      await expect(
        staff(`select public.crm_party_facets('${id.TA}',null,null) facets`),
      ).resolves.toEqual([{ facets: empty }]);
    }));

  it.each([false, true])(
    "matches phone digits alongside literal text only for visible preferred numbers (join touch %s)",
    (joinTouch) =>
      seeded(async (id, staff) => {
        await db.query(
          "update donors set phone='+1-555-03 4',mobile='88-99' where id in ($1,$2,$3)",
          [id.dA, id.dC, id.dAB],
        );
        await db.query(
          "update parties set display_name='Unit 3/4' where id=$1",
          [id.pD2],
        );
        await db.query(
          "update donors set email='unit@example.test' where id=$1",
          [id.d2],
        );

        const read = (term: string) =>
          staff(
            `select party_id,phone from public.crm_party_rows('${id.TA}','${term}',${joinTouch}) order by display_name`,
          );

        const phones = [id.pDC, id.pDA].map((party_id) => ({
          party_id,
          phone: "+1-555-03 4",
        }));

        const unit = { party_id: id.pD2, phone: null };

        for (const term of [
          "+1-555-03 4",
          "1555034",
          "1 (555) 034",
          "555.034",
          "+",
          "5",
        ]) {
          await expect(read(term), term).resolves.toEqual(phones);
        }

        await expect(read("3/4")).resolves.toEqual([...phones, unit]);
        await expect(read("Unit 3/4")).resolves.toEqual([unit]);

        for (const term of ["88/99", "+4", "()", "155%5034", "155_5034"]) {
          await expect(read(term), term).resolves.toEqual([]);
        }
      }),
  );

  it("prefers phone, then mobile, then work phone", () =>
    seeded(async (id, staff) => {
      await db.query(
        "update donors set email='phone@example.test', work_phone=' 303 ' where id=$1",
        [id.dA],
      );

      for (const [phone, mobile, preferred] of [
        [" 101 ", "202", "101"],
        [" ", "202", "202"],
        ["\t\u00A0\uFEFF", "\n202\u3000", "202"],
        [null, " ", "303"],
      ]) {
        await db.query("update donors set phone=$2,mobile=$3 where id=$1", [
          id.dA,
          phone,
          mobile,
        ]);
        await expect(
          staff(
            `select phone from public.crm_party_rows('${id.TA}') where party_id='${id.pDA}'`,
          ),
        ).resolves.toEqual([{ phone: preferred }]);

        for (const term of ["101", "202", "303"]) {
          await expect(
            staff(
              `select party_id from public.crm_party_rows('${id.TA}','${term}') where party_id='${id.pDA}'`,
            ),
          ).resolves.toEqual(term === preferred ? [{ party_id: id.pDA }] : []);
        }
      }
    }));

  it("uses the same half-open interval for memberships, household totals and contacts", () =>
    seeded(async (id, staff) => {
      const current = await household(db, id.TA);
      const future = await household(db, id.TA);
      const member = await party(db, "person", id.TA);
      const org = await party(db, "org", id.TA);
      await db.query(
        `insert into household_members(tenant_id,household_id,member_party_id,started_at,ended_at) values
      ($1,$2,$4,now(),now()+interval '1 day'),($1,$3,$4,now()+interval '1 day',null),
      ($1,$2,$5,now()-interval '1 day',now()),($1,$3,$5,now()+interval '2 days',null)`,
        [id.TA, current, future, member, id.pMA],
      );
      await db.query(
        "insert into org_profiles(tenant_id,id,org_type) values($1,$2,'school')",
        [id.TA, org],
      );
      await db.query(
        `insert into org_contacts(tenant_id,org_party_id,contact_party_id,started_at,ended_at) values
      ($1,$2,$3,now(),now()+interval '1 day'),($1,$2,$4,now()-interval '1 day',now()),
      ($1,$2,$5,now()+interval '1 day',null),($1,$2,$4,now()+interval '1 day',null)`,
        [id.TA, org, member, id.pMA, id.pM2],
      );
      const rows = `public.crm_party_rows('${id.TA}')`;
      await expect(
        staff(
          `select household_party_id from ${rows} where party_id='${member}'`,
        ),
      ).resolves.toEqual([{ household_party_id: current }]);
      await expect(
        staff(
          `select household_party_id from ${rows} where party_id='${id.pMA}'`,
        ),
      ).resolves.toEqual([{ household_party_id: null }]);
      await expect(
        staff(
          `select party_id,member_count::int from ${rows} where party_kind='household' order by member_count desc`,
        ),
      ).resolves.toEqual([
        { party_id: current, member_count: 1 },
        { party_id: future, member_count: 0 },
      ]);
      await expect(
        staff(`select contact_count::int from ${rows} where party_id='${org}'`),
      ).resolves.toEqual([{ contact_count: 1 }]);
    }));
});
