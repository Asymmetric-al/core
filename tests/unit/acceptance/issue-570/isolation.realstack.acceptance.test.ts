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
  A,
  B,
  denied,
  migrated,
  party,
  household,
  joinHousehold,
} from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const columns = {
  households:
    "tenant_id id party_kind head_party_id head_party_kind include_in_name include_in_greeting created_at updated_at",
  household_members:
    "tenant_id id household_id member_party_id member_party_kind role include_in_name include_in_greeting started_at ended_at created_at updated_at",
  org_profiles:
    "tenant_id id party_kind org_type legal_name ein is_matching_gift_company created_at updated_at",
  org_contacts:
    "tenant_id id org_party_id contact_party_id contact_party_kind started_at ended_at created_at updated_at",
};

const columnGrants = new Map(
  Object.entries({
    households:
      "tenant_id=ar id=ar head_party_id=arw include_in_name=arw include_in_greeting=arw updated_at=w",
    household_members:
      "tenant_id=ar id=r household_id=ar member_party_id=ar role=a include_in_name=a include_in_greeting=a started_at=ar ended_at=rw updated_at=w",
    org_profiles:
      "tenant_id=ar id=ar org_type=arw legal_name=arw ein=arw is_matching_gift_company=arw updated_at=w",
    org_contacts:
      "tenant_id=ar id=r org_party_id=ar contact_party_id=ar started_at=ar ended_at=rw updated_at=w",
  }),
);

const tables = Object.keys(columns);
const all = ["parties", ...tables];

describe.skipIf(!ADMIN_URL)("AL-570 party schema and isolation", () => {
  const { db, rollback } = migrated();

  it("pins every column, composite primary key, forced policy, grant and publication on each subtype and relationship", async () => {
    for (const [table, fields] of Object.entries(columns)) {
      const name = `public.${table}`;
      expect(
        (
          await db.query(
            `select relrowsecurity,relforcerowsecurity,relacl::text acl,
        (select string_agg(attname,' ' order by attnum) from pg_attribute where attrelid=c.oid and attnum>0 and not attisdropped) fields,
        (select pg_get_constraintdef(oid) from pg_constraint where conrelid=c.oid and contype='p') pk,
        (select count(*)::int from pg_publication_tables where schemaname='public' and tablename=c.relname) publications,
        (select string_agg(attname || '=' || attacl::text, ' ' order by attnum) from pg_attribute where attrelid=c.oid and attacl is not null) extra_grants
        from pg_class c where c.oid=$1::regclass`,
            [name],
          )
        ).rows,
        name,
      ).toEqual([
        {
          relrowsecurity: true,
          relforcerowsecurity: true,
          acl: "{postgres=arwdDxtm/postgres,authenticated=r/postgres}",
          fields,
          pk: "PRIMARY KEY (tenant_id, id)",
          publications: 0,
          extra_grants: columnGrants
            .get(table)
            ?.replaceAll(/[=]([arw]+)/g, "={tenant_guard=$1/postgres}"),
        },
      ]);
      expect(
        (
          await db.query(
            `select policyname,roles::text,cmd,qual,with_check from pg_policies
        where schemaname='public' and tablename=$1 order by policyname collate "C"`,
            [table],
          )
        ).rows,
      ).toEqual([
        {
          policyname: `${table}_staff_select`,
          roles: "{authenticated}",
          cmd: "SELECT",
          qual: "((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.staff_read() AS staff_read))",
          with_check: null,
        },
        {
          policyname: "tenant_guard_isolation",
          roles: "{tenant_guard}",
          cmd: "ALL",
          qual: "(tenant_id = tenant_guard.current_tenant_id())",
          with_check: "(tenant_id = tenant_guard.current_tenant_id())",
        },
      ]);
    }

    expect(
      (
        await db.query(
          "select conname from pg_constraint where confrelid='public.org_contacts'::regclass",
        )
      ).rows,
    ).toEqual([]);
    expect(
      (
        await db.query(`select column_name from information_schema.columns where table_schema='public' and table_name='parties'
      and column_name ~ '(email|phone|mobile|address|street|city|postal|zip|country|website|fax)'`)
      ).rows,
    ).toEqual([]);
  });

  it("matches the organization, ID and generated kind on every reference to a party", async () => {
    expect(
      (
        await db.query(
          `select conrelid::regclass::text relation,pg_get_constraintdef(oid) fk
      from pg_constraint where conrelid::regclass::text=any($1) and confrelid='public.parties'::regclass order by conrelid::regclass::text collate "C",2`,
          [tables],
        )
      ).rows,
    ).toEqual(
      [
        ["household_members", "member_party_id, member_party_kind"],
        ["households", "head_party_id, head_party_kind"],
        ["households", "id, party_kind"],
        ["org_contacts", "contact_party_id, contact_party_kind"],
        ["org_profiles", "id, party_kind"],
      ].map(([relation, key]) => ({
        relation,
        fk: `FOREIGN KEY (tenant_id, ${key}) REFERENCES parties(tenant_id, id, party_kind)`,
      })),
    );
    expect(
      (
        await db.query(
          `select table_name,column_name,generation_expression from information_schema.columns where table_schema='public'
      and table_name=any($1) and is_generated='ALWAYS' and data_type='text' and is_nullable='NO' order by table_name collate "C",column_name`,
          [tables],
        )
      ).rows,
    ).toEqual(
      [
        ["household_members", "member_party_kind", "person"],
        ["households", "head_party_kind", "person"],
        ["households", "party_kind", "household"],
        ["org_contacts", "contact_party_kind", "person"],
        ["org_profiles", "party_kind", "org"],
      ].map(([table_name, column_name, kind]) => ({
        table_name,
        column_name,
        generation_expression: `'${kind}'::text`,
      })),
    );
    expect(
      (
        await db.query(
          `select indexname from pg_indexes where schemaname='public' and tablename=any($1) and indexdef like 'CREATE UNIQUE INDEX%WHERE (ended_at IS NULL)' order by 1`,
          [tables],
        )
      ).rows,
    ).toEqual([
      { indexname: "household_members_one_open_uidx" },
      { indexname: "org_contacts_one_open_uidx" },
    ]);
  });

  it("uses checked text with the exact allowed values, nullable with no default and exact guard column grants", async () => {
    for (const [table, key, values] of [
      ["parties", "party_kind", ["person", "household", "org"]],
      [
        "parties",
        "party_kind_source",
        ["staff", "import", "ministry", "donor_type"],
      ],
      ["household_members", "role", ["spouse", "partner", "child"]],
      [
        "org_profiles",
        "org_type",
        [
          "church",
          "school",
          "foundation",
          "business",
          "daf_sponsor",
          "partner",
          "agency",
        ],
      ],
    ] as const) {
      expect(
        (
          await db.query(
            `select a.atttypid::regtype::text type,a.attnotnull,a.atthasdef,a.attacl::text,c.convalidated,
        pg_get_constraintdef(c.oid) definition from pg_attribute a join pg_constraint c on c.conrelid=a.attrelid
        where a.attrelid=$1::regclass and a.attname=$2 and c.conname=$3`,
            [table, key, `${table}_${key}_check`],
          )
        ).rows,
      ).toEqual([
        {
          type: "text",
          attnotnull: false,
          atthasdef: false,
          attacl: {
            parties: "{tenant_guard=aw/postgres}",
            household_members: "{tenant_guard=a/postgres}",
            org_profiles: "{tenant_guard=arw/postgres}",
          }[table],
          convalidated: true,
          definition: `CHECK ((${key} = ANY (ARRAY[${values.map((v) => `'${v}'::text`).join(", ")}])))`,
        },
      ]);
    }

    expect(
      (
        await db.query(
          `select pg_get_constraintdef(oid) d from pg_constraint where conrelid='parties'::regclass and convalidated and conname in ('parties_party_kind_documented_check','parties_tenant_id_id_kind_key') order by conname`,
        )
      ).rows,
    ).toEqual([
      { d: "CHECK (((party_kind IS NULL) = (party_kind_source IS NULL)))" },
      { d: "UNIQUE (tenant_id, id, party_kind)" },
    ]);
  });

  it("keeps the kind functions private with an empty search path and grants the guard only the recorder and evidence helper", async () => {
    const functions = [
      "donor_organization_evidence",
      "guard_party_kind",
      "record_party_kind",
      "record_worker_party_kind",
      "record_donor_party_kind",
      "import_donor_type",
      "record_import_party_kind",
      "household_members_no_overlap",
      "fill_party_kinds",
    ];

    expect(
      (
        await db.query(
          `select proname,prosecdef,proconfig,proacl::text from pg_proc where pronamespace='private'::regnamespace and proname=any($1) order by proname collate "C"`,
          [functions],
        )
      ).rows,
    ).toEqual(
      functions.toSorted().map((proname) => ({
        proname,
        prosecdef: [
          "donor_organization_evidence",
          "record_worker_party_kind",
          "record_donor_party_kind",
          "record_import_party_kind",
        ].includes(proname),
        proconfig: ['search_path=""'],
        proacl: ["donor_organization_evidence", "record_party_kind"].includes(
          proname,
        )
          ? "{postgres=X/postgres,tenant_guard=X/postgres}"
          : "{postgres=X/postgres}",
      })),
    );
    await rollback(async () => {
      const target = await party(db, null, B);

      for (const role of ["anon", "authenticated", "service_role"]) {
        await db.query(`set local role ${role}`);
        await denied(
          db,
          "42501",
          "select private.donor_organization_evidence($1,$2)",
          [B, target],
        );
        await db.query("reset role");
      }

      await db.query("set local role tenant_guard");
      await denied(
        db,
        "42501",
        "select private.donor_organization_evidence($1,$2)",
        [B, target],
      );
      await db.query("select set_config('app.current_tenant_id',$1,true)", [A]);
      await denied(
        db,
        "42501",
        "select private.donor_organization_evidence($1,$2)",
        [B, target],
      );
      await db.query("reset role");
    });
    expect(
      (
        await db.query(
          `select relrowsecurity,relforcerowsecurity,relacl::text acl,
          (select count(*)::int from pg_policies where schemaname='private' and tablename='party_kind_donor_exclusions') policies
          from pg_class where oid='private.party_kind_donor_exclusions'::regclass`,
        )
      ).rows,
    ).toEqual([
      {
        relrowsecurity: true,
        relforcerowsecurity: true,
        acl: "{postgres=arwdDxtm/postgres}",
        policies: 0,
      },
    ]);
  });

  it("seeds both organizations, ten organization donors, two unknown individual donors, one worker donor and three staff decisions", async () => {
    for (const table of tables) {
      expect(
        (
          await db.query(
            `select distinct tenant_id from public.${table} where tenant_id in ($1,$2) order by 1`,
            [A, B],
          )
        ).rows,
      ).toEqual([{ tenant_id: A }, { tenant_id: B }]);
    }

    expect(
      (
        await db.query(
          `select party_kind,party_kind_source,count(*)::int n from public.donors d join public.parties p on p.id=d.party_id where d.tenant_id=$1 and d.id::text like '30000000-0000-0000-0000-%' group by 1,2 order by 2`,
          [A],
        )
      ).rows,
    ).toEqual([
      { party_kind: "org", party_kind_source: "donor_type", n: 10 },
      { party_kind: "person", party_kind_source: "ministry", n: 1 },
      { party_kind: "person", party_kind_source: "staff", n: 3 },
      { party_kind: null, party_kind_source: null, n: 2 },
    ]);
    expect(
      (
        await db.query(
          "select 1 from household_members where tenant_id=$1 and ended_at<now()",
          [A],
        )
      ).rows,
    ).toHaveLength(1);
  });

  it("admits only staff of the selected organization, including with excessive table rights, and rejects writes", () =>
    rollback(async () => {
      const id = fixtureIds();
      await db.query(fixtureSql(id));
      await db.query("delete from authz.memberships where user_id=$1", [
        id.UD2,
      ]);
      const as = keepAs(db, id);

      for (const [tenant, person] of [
        [id.TA, id.pMA],
        [id.TB, id.pMB],
      ] as const) {
        const home = await household(db, tenant);
        await db.query(joinHousehold, [
          tenant,
          home,
          person,
          "2001-01-01",
          null,
          null,
        ]);
        const org = await party(db, "org", tenant);
        await db.query(
          "insert into public.org_profiles(tenant_id,id) values($1,$2)",
          [tenant, org],
        );
        await db.query(
          "insert into public.org_contacts(tenant_id,org_party_id,contact_party_id) values($1,$2,$3)",
          [tenant, org, person],
        );
      }

      const staff = caller(id, "US", "mS", "TA");
      const other = caller(id, "UBS", "mBS", "TB");

      for (const table of all) {
        const name = `public.${table}`;
        const sql = `select distinct tenant_id from (select tenant_id,${table === "parties" ? "party_kind,party_kind_source" : "id"} from ${name}) visible where tenant_id in ('${id.TA}','${id.TB}')`;

        const insert =
          table === "parties"
            ? `insert into ${name}(tenant_id,display_name,party_kind,party_kind_source) values ('${id.TB}','Test','org','staff')`
            : `insert into ${name}(tenant_id,id) values ('${id.TB}',gen_random_uuid())`;

        const set =
          table === "parties"
            ? "party_kind=null,party_kind_source=null"
            : "updated_at=now()";

        const writes = [
          `update ${name} set ${set} where tenant_id='${id.TB}'`,
          `delete from ${name} where tenant_id='${id.TB}'`,
        ] as const;

        for (const [who, tenant] of [
          [staff, id.TA],
          [other, id.TB],
        ] as const) {
          await expect(
            as("authenticated", who, sql),
            name,
          ).resolves.toMatchObject({
            code: null,
            rows: [{ tenant_id: tenant }],
          });
        }

        for (const who of [
          caller(id, "UDA", "mDA", "TA"),
          caller(id, "UM", "mM", "TA"),
          caller(id, "UD2", "mS", "TA"),
        ]) {
          await expect(as("authenticated", who, sql)).resolves.toMatchObject({
            code: null,
            rows: [],
          });
        }

        await expect(as("anon", {}, sql)).resolves.toMatchObject({
          code: "42501",
        });

        for (const role of ["anon", "authenticated", "service_role"]) {
          await db.query(`set local role ${role}`);

          for (const stmt of [insert, ...writes]) {
            await denied(db, "42501", stmt);
          }

          await db.query("reset role");
        }

        await db.query("set local role tenant_guard");
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          id.TA,
        ]);
        await denied(db, "42501", insert);
        await expect(db.query(writes[0])).resolves.toMatchObject({
          rowCount: 0,
        });
        await denied(db, "42501", writes[1]);
        await db.query("reset role");

        await db.query(
          `grant all on ${name} to anon,authenticated,tenant_guard`,
        );

        for (const role of ["anon", "authenticated", "tenant_guard"]) {
          await db.query("select set_config('app.current_tenant_id',$1,true)", [
            id.TA,
          ]);
          await expect(as(role, staff, sql), role).resolves.toMatchObject({
            code: null,
            rows: role === "anon" ? [] : [{ tenant_id: id.TA }],
          });

          for (const stmt of writes) {
            await db.query(
              "select set_config('app.current_tenant_id',$1,true)",
              [id.TA],
            );
            await expect(
              as(role, staff, `${stmt} returning id`),
            ).resolves.toMatchObject({ code: null, rows: [] });
          }

          await db.query("select set_config('app.current_tenant_id',$1,true)", [
            id.TA,
          ]);
          await expect(as(role, staff, insert)).resolves.toMatchObject({
            code: "42501",
          });
        }
      }

      for (const set of [
        "is_active=false",
        "is_active=false, revoked_at=now()",
      ]) {
        await db.query(`update authz.memberships set ${set} where id=$1`, [
          id.mS,
        ]);

        for (const table of all) {
          await expect(
            as("authenticated", staff, `select * from public.${table}`),
          ).resolves.toMatchObject({ code: null, rows: [] });
        }
      }
    }));
});
