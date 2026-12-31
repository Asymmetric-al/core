import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { describe, expect, it, test } from "vitest";
import { partyDefinitionSchema } from "@asym/database/types";
import { denied, migrated } from "../issue-570/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  backendPid,
  caller,
  fixtureIds,
  fixtureSql,
  keepAs,
  waitsOn,
} from "../issue-2678/harness";
import { readColumn, readText } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const definition = partyDefinitionSchema.parse({
  version: 1,
  viewType: "table",
  columns: ["name", "tags"],
  sort: [{ field: "name", dir: "asc" }],
  filters: {
    and: [
      {
        or: [
          { field: "portal", op: "is", value: false },
          { field: "worker", op: "is", value: true },
        ],
      },
      { field: "kind", op: "in", value: ["person"] },
    ],
  },
});

const table = "public.crm_table_named_views";
const people = "crm.people";

function create(
  tenant: string,
  name: string,
  {
    isDefault = false,
    ...extra
  }: {
    isDefault?: boolean;
    visibility?: string;
    definition?: typeof definition;
  } = {},
) {
  const payload = JSON.stringify({ definition, ...extra });

  return `select id,settings,updated_at::text stamp from public.create_crm_table_named_view('${tenant}','crm.people','${name}',${isDefault},1,null,'${payload}')`;
}

function remove(tenant: string, id: string, next?: string) {
  return `select public.delete_crm_table_named_view('${tenant}','crm.people','${id}',${next ? `'${next}'` : "null"}) result`;
}

function rename(
  tenant: string,
  id: string,
  stamp: string,
  name = "Renamed",
  isDefault?: boolean,
) {
  return `select name from public.update_crm_table_named_view('${tenant}','crm.people','${id}','${name}',true,${isDefault ?? "null"},${isDefault !== undefined},1,null,false,'{"expectedUpdatedAt":"${stamp}"}',true)`;
}

function choose(tenant: string, id: string) {
  return `select settings from public.save_crm_user_table_preference('${tenant}','crm.people',null,false,1,'{"activeViewId":"${id}"}')`;
}

describe.skipIf(!ADMIN_URL)("AL-611 saved staff views", () => {
  const { db, rollback } = migrated();

  const seeded = (
    run: (
      id: ReturnType<typeof fixtureIds>,
      as: ReturnType<typeof keepAs>,
    ) => Promise<void>,
  ) =>
    rollback(async () => {
      const id = fixtureIds();
      await db.query(fixtureSql(id));
      await run(id, keepAs(db, id));
    });

  it("seeds old and new tenants once, with ordered live definitions and a stable key", () =>
    seeded(async (id) => {
      const query = `select id,table_id,name,system_key,position,profile_id,settings from ${table} where tenant_id=$1 and is_system order by table_id, position`;

      const { rows } = await db.query<{
        name: string;
        table_id: string;
        position: number;
        profile_id: string | null;
        settings: unknown;
      }>(query, [id.TA]);

      expect(rows).toHaveLength(15);

      for (const list of [
        "records",
        "people",
        "organizations",
        "churches",
        "households",
      ]) {
        const part = rows.filter((row) => row.table_id === `crm.${list}`);
        expect(part.map((r) => r.name)).toEqual([
          `Active ${list}`,
          "Recently changed",
          list === "records" ? "Kind not known" : "Archived and merged",
        ]);
        expect(part.map((r) => r.position)).toEqual([1, 2, 3]);

        for (const row of part) {
          expect(row.profile_id).toBeNull();
          expect(partyDefinitionSchema.parse(row.settings).viewType).toBe(
            "table",
          );
        }
      }

      expect(
        (
          await db.query(
            `select id from public.tenants t where (select count(*) from ${table} v where v.tenant_id=t.id and v.is_system)<>15`,
          )
        ).rows,
      ).toEqual([]);
      await db.query("select private.seed_crm_party_views(array[$1::uuid])", [
        id.TA,
      ]);
      expect((await db.query(query, [id.TA])).rows).toEqual(rows);
      await denied(
        db,
        "23505",
        `insert into ${table}(tenant_id,table_id,name,is_system,system_key,position) select tenant_id,table_id,'Different',true,system_key,7 from ${table} where tenant_id=$1 and is_system limit 1`,
        [id.TA],
      );
    }));

  it("requires exactly one owner for private views and none for system views", () =>
    seeded(async (id) => {
      await denied(
        db,
        "23514",
        `insert into ${table}(tenant_id,table_id,name) values ($1,'crm.people','Missing owner')`,
        [id.TA],
      );
      await denied(
        db,
        "23514",
        `insert into ${table}(tenant_id,table_id,name,is_system,profile_id,system_key,position) values ($1,'crm.people','Wrong owner',true,$2,'invalid',5)`,
        [id.TA, id.US],
      );

      expect(
        (
          await db.query(
            `select count(*)::int n from ${table} where tenant_id=$1 and not is_system`,
            [id.TA],
          )
        ).rows,
      ).toEqual([{ n: 0 }]);

      for (const [column, value] of [
        ["position", "0"],
        ["position", "-1"],
        ["visibility", "public"],
        ["view_type", "calendar"],
      ]) {
        await denied(
          db,
          "23514",
          `insert into ${table}(tenant_id,table_id,name,profile_id,${column}) values ($1,'crm.people','Wrong enum',$2,$3)`,
          [id.TA, id.US, value],
        );
      }
    }));

  it.each(["origin", "replica"])(
    "deletes views, personal choices and organization choices in %s mode",
    (mode) =>
      seeded(async (fixture) => {
        const id = randomUUID();
        await db.query(
          "insert into public.tenants(id,name,slug) values($1::uuid,'Views',$1::uuid::text)",
          [id],
        );

        const rows = () =>
          db.query(`select id from ${table} where tenant_id=$1`, [id]);

        expect((await rows()).rowCount).toBe(15);
        await db.query(
          `insert into public.crm_table_user_preferences(tenant_id,profile_id,table_id,settings)
           select tenant_id,$2,table_id,jsonb_build_object('activeViewId',id) from ${table} where tenant_id=$1 and position=1`,
          [id, fixture.US],
        );
        await db.query(
          `insert into public.crm_table_tenant_defaults(tenant_id,table_id,settings) select tenant_id,table_id,jsonb_build_object('activeViewId',id) from ${table} where tenant_id=$1 and position=2`,
          [id],
        );
        await db.query(
          `insert into public.crm_table_preference_audit_events(tenant_id,table_id,scope,before_snapshot,after_snapshot)
           select tenant_id,table_id,'tenant_default','{}',settings from public.crm_table_tenant_defaults where tenant_id=$1`,
          [id],
        );
        await db.query(`set local session_replication_role=${mode}`);
        await db.query("delete from public.tenants where id=$1", [id]);
        expect(
          (
            await db.query(
              "select 1 from public.crm_table_user_preferences where tenant_id=$1 union all select 1 from public.crm_table_tenant_defaults where tenant_id=$1 union all select 1 from public.crm_table_preference_audit_events where tenant_id=$1",
              [id],
            )
          ).rowCount,
        ).toBe(0);
        expect((await rows()).rowCount).toBe(0);
      }),
  );

  it("refuses deleting an organization that still holds gift history preferences", () =>
    seeded(async (fixture) => {
      const id = randomUUID();
      await db.query(
        "insert into public.tenants(id,name,slug) values($1::uuid,'GiftKeep',$1::uuid::text)",
        [id],
      );

      for (const [tableName, insertSql, params] of [
        [
          "public.crm_table_tenant_defaults",
          "insert into public.crm_table_tenant_defaults(tenant_id,table_id,settings) values ($1,'crm.giftHistory','{\"columns\":{\"designation\":true}}')",
          [id],
        ],
        [
          "public.crm_table_user_preferences",
          "insert into public.crm_table_user_preferences(tenant_id,profile_id,table_id,settings) values ($1,$2,'crm.giftHistory','{\"columns\":{\"designation\":true}}')",
          [id, fixture.US],
        ],
        [
          "public.crm_table_named_views",
          `insert into ${table}(tenant_id,profile_id,table_id,name,settings) values ($1,$2,'crm.giftHistory','Saved gift view','{}')`,
          [id, fixture.US],
        ],
        [
          "public.crm_table_preference_audit_events",
          "insert into public.crm_table_preference_audit_events(tenant_id,table_id,scope,before_snapshot,after_snapshot) values ($1,'crm.giftHistory','tenant_default','{}','{}')",
          [id],
        ],
      ] as const) {
        await db.query(insertSql, [...params]);
        await denied(db, "23503", "delete from public.tenants where id=$1", [
          id,
        ]);
        expect(
          (
            await db.query(
              `select 1 from ${tableName} where tenant_id=$1 and table_id='crm.giftHistory'`,
              [id],
            )
          ).rowCount,
        ).toBe(1);
        await db.query(
          `delete from ${tableName} where tenant_id=$1 and table_id='crm.giftHistory'`,
          [id],
        );
      }

      await db.query("delete from public.tenants where id=$1", [id]);
    }));

  it("restricts organization default rows for party lists to a text or null activeViewId", () =>
    seeded(async (id) => {
      for (const [pinned, settings] of [
        ["pin", "{}"],
        [null, "[]"],
        [null, '{"other":1}'],
        [
          null,
          '{"activeViewId":"00000000-0000-4000-8000-000000000001","other":1}',
        ],
        [null, '{"activeViewId":5}'],
        [null, '{"activeViewId":true}'],
        [null, '{"activeViewId":[]}'],
        [null, '{"activeViewId":{}}'],
      ] as const) {
        await denied(
          db,
          "23514",
          "insert into public.crm_table_tenant_defaults(tenant_id,table_id,pinned_action_id,settings) values ($1,'crm.people',$2,$3::jsonb)",
          [id.TA, pinned, settings],
        );
      }

      const inserted = await db.query(
        `insert into public.crm_table_tenant_defaults(tenant_id,table_id,pinned_action_id,settings) values
         ($1,'crm.people',null,'{}'::jsonb),
         ($1,'crm.churches',null,'{"activeViewId":null}'::jsonb),
         ($1,'crm.households',null,'{"activeViewId":"00000000-0000-4000-8000-000000000001"}'::jsonb),
         ($1,'crm.giftHistory','pin','{"columns":{"designation":true}}'::jsonb)`,
        [id.TA],
      );

      expect(inserted.rowCount).toBe(4);
    }));

  it("accepts the previous release's insert and profile-only read unchanged", () =>
    seeded(async (id, as) => {
      await db.query(
        `insert into ${table}(tenant_id,profile_id,table_id,name,is_default,schema_version,pinned_action_id,settings)
   values($1,$2,'crm.giftHistory','Old view',true,1,null,'{"columns":{"designation":true}}')`,
        [id.TA, id.US],
      );
      const staff = caller(id, "US", "mS", "TA");

      const read = await as(
        "authenticated",
        staff,
        `select name,is_default,settings from ${table} where tenant_id='${id.TA}' and profile_id='${id.US}'`,
      );

      expect(read.rows).toEqual([
        {
          name: "Old view",
          is_default: true,
          settings: { columns: { designation: true } },
        },
      ]);
      expect(
        (await as("authenticated", staff, `update ${table} set name='direct'`))
          .code,
      ).toBe("42501");
    }));

  it("isolates every private read and write by profile and organization and refuses system changes", () =>
    seeded(async (id, as) => {
      await db.query(
        "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_active) values ($1,$2,$3,'staff','development',true)",
        [id.pDC, id.UBS, id.TA],
      );
      const owner = caller(id, "US", "mS", "TA");
      const other = caller(id, "UBS", "pDC", "TA");
      const foreign = caller(id, "UBS", "mBS", "TB");
      const write = await as("authenticated", owner, create(id.TA, "Mine"));
      expect(write.code, write.message).toBeNull();
      const own = readText(readColumn(write.rows[0], "id"));
      const stamp = readText(readColumn(write.rows[0], "stamp"));
      expect(write.rows[0]?.settings).toEqual(definition);
      const read = `select id from ${table} where table_id='crm.people' order by is_system desc,position`;
      const mine = await as("authenticated", owner, read);
      expect(mine.rows).toHaveLength(4);
      const system = readText(readColumn(mine.rows[0], "id"));
      expect((await as("authenticated", other, read)).rows).toEqual(
        mine.rows.slice(0, 3),
      );
      expect((await as("authenticated", foreign, read)).rows).toHaveLength(3);

      for (const unavailable of [own, randomUUID()]) {
        for (const sql of [
          rename(id.TA, unavailable, stamp),
          remove(id.TA, unavailable),
        ]) {
          expect((await as("authenticated", other, sql)).code).toBe("PT409");
        }

        expect(
          (await as("authenticated", other, choose(id.TA, unavailable))).code,
        ).toBe("P0002");
      }

      for (const who of [other, foreign]) {
        expect(
          (
            await as(
              "authenticated",
              who,
              `select id from ${table} where id='${own}'`,
            )
          ).rows,
        ).toEqual([]);

        for (const sql of [
          rename(id.TA, own, stamp),
          remove(id.TA, own),
          choose(id.TA, own),
        ]) {
          expect((await as("authenticated", who, sql)).code).not.toBeNull();
        }
      }

      expect(
        (await as("authenticated", foreign, choose(id.TB, system))).code,
      ).toBe("P0002");

      for (const who of [
        caller(id, "UDA", "mDA", "TA"),
        caller(id, "UM", "mM", "TA"),
      ]) {
        expect((await as("authenticated", who, read)).rows).toHaveLength(0);
        expect((await as("authenticated", who, create(id.TA, "No"))).code).toBe(
          "42501",
        );
      }

      for (const sql of [rename(id.TA, system, stamp), remove(id.TA, system)]) {
        await expect(as("authenticated", owner, sql)).resolves.toMatchObject({
          code: "42501",
          message: "system_view",
        });
      }

      expect((await as("authenticated", owner, read)).rows).toEqual(mine.rows);
    }));

  it("honours either kind of personal default, clears a deleted default, and detects both stale saves", () =>
    seeded(async (id, as) => {
      const staff = caller(id, "US", "mS", "TA");
      const run = (sql: string) => as("authenticated", staff, sql);
      const write = await run(create(id.TA, "Original"));
      expect(write.code, write.message).toBeNull();
      const own = readText(readColumn(write.rows[0], "id"));
      const stamp = readText(readColumn(write.rows[0], "stamp"));

      const system = readText(
        readColumn(
          (
            await run(
              `select id from ${table} where is_system and table_id='crm.people' and position=2`,
            )
          ).rows[0],
          "id",
        ),
      );

      for (const viewId of [system, own]) {
        expect((await run(choose(id.TA, viewId))).rows).toEqual([
          { settings: { activeViewId: viewId } },
        ]);
      }

      const edit = rename(id.TA, own, stamp);
      expect((await run(edit)).rows).toEqual([{ name: "Renamed" }]);
      expect((await run(edit)).code).toBe("PT409");
      expect((await run(remove(id.TA, own))).code).toBeNull();
      expect((await run(edit)).code).toBe("PT409");
      expect(
        (
          await run(
            "select settings from public.crm_table_user_preferences where table_id='crm.people'",
          )
        ).rows,
      ).toEqual([{ settings: {} }]);
    }));

  it("refuses sharing, board definitions and unauthorized defaults at the database boundary", () =>
    seeded(async (id, as) => {
      const run = (sql: string) =>
        as("authenticated", caller(id, "US", "mS", "TA"), sql);

      for (const visibility of ["team", "everyone"]) {
        await expect(
          run(create(id.TA, "Not shared", { visibility })),
        ).resolves.toMatchObject({
          code: "42501",
          message: "view_sharing_unavailable",
        });
      }

      await expect(
        run(
          create(id.TA, "No board", {
            definition: { ...definition, viewType: "board" },
          }),
        ),
      ).resolves.toMatchObject({ code: "42501", message: "board_unavailable" });
      expect(
        (
          await run(
            `select public.save_crm_tenant_table_default('${id.TA}','crm.people',null,false,1,'{}')`,
          )
        ).code,
      ).toBe("42501");
    }));

  it("requires CRM access to read, create, rename, delete or choose a view", () =>
    seeded(async (id, as) => {
      const staff = caller(id, "US", "mS", "TA");
      const run = (sql: string) => as("authenticated", staff, sql);
      const { rows } = await run(create(id.TA, "Private"));
      const own = readText(readColumn(rows[0], "id"));
      const stamp = readText(readColumn(rows[0], "stamp"));
      await db.query(
        `create or replace function authz.assignment_capabilities(p_assignment_id uuid) returns text[] language sql stable parallel safe set search_path='' as $$ select '{}'::text[] $$`,
      );
      expect(
        (
          await run(
            "select authz.assignment_is('staff') staff, authz.assignment_holds('admin.crm.manage') crm",
          )
        ).rows,
      ).toEqual([{ staff: true, crm: false }]);
      expect(
        (await run(`select id from ${table} where table_id='crm.people'`)).rows,
      ).toEqual([]);

      for (const sql of [
        create(id.TA, "Second"),
        rename(id.TA, own, stamp),
        remove(id.TA, own),
        choose(id.TA, own),
      ]) {
        expect((await run(sql)).code).toBe("42501");
      }
    }));

  it("requires a visible name and a definition of at most 64 KiB", () =>
    seeded(async (id, as) => {
      const run = (sql: string) =>
        as("authenticated", caller(id, "US", "mS", "TA"), sql);

      const { rows } = await run(create(id.TA, "Original"));
      const own = readText(readColumn(rows[0], "id"));
      const stamp = readText(readColumn(rows[0], "stamp"));

      for (const name of [
        "\u200B\u200D\u200C\u2060\uFEFF",
        "\t \u3000",
        "\u202E\u0001",
      ]) {
        expect((await run(create(id.TA, name))).code).toBe("22023");
        expect((await run(rename(id.TA, own, stamp, name))).code).toBe("22023");
      }

      const large = {
        ...definition,
        filters: {
          and: [{ field: "tags", op: "any", value: ["界".repeat(22_000)] }],
        },
      } as const;

      await expect(
        run(
          create(id.TA, "Large", {
            definition: partyDefinitionSchema.parse(large),
          }),
        ),
      ).resolves.toMatchObject({ code: "22023", message: "invalid_view" });
    }));

  it("keeps manual column choices on create, update and read", () =>
    seeded(async (id, as) => {
      const run = (sql: string) =>
        as("authenticated", caller(id, "US", "mS", "TA"), sql);

      const initial = partyDefinitionSchema.parse({
        ...definition,
        keepVisible: ["tags"],
      });

      const created = await run(
        create(id.TA, "Manual", { definition: initial }),
      );

      expect(created.rows[0]?.settings).toEqual(initial);
      const own = readText(readColumn(created.rows[0], "id"));
      const updated = { ...definition, keepVisible: ["name", "tags"] };

      const payload = JSON.stringify({
        definition: updated,
        expectedUpdatedAt: readText(readColumn(created.rows[0], "stamp")),
      });

      await expect(
        run(
          `select settings from public.update_crm_table_named_view('${id.TA}','crm.people','${own}',null,false,null,false,1,null,false,'${payload}',true)`,
        ),
      ).resolves.toMatchObject({ rows: [{ settings: updated }] });
      await expect(
        run(`select settings from ${table} where id='${own}'`),
      ).resolves.toMatchObject({ rows: [{ settings: updated }] });
    }));

  it("refuses definitions of the wrong shape on create and update", () =>
    seeded(async (id, as) => {
      const run = (sql: string) =>
        as("authenticated", caller(id, "US", "mS", "TA"), sql);

      const { rows } = await run(create(id.TA, "Valid"));
      const own = readText(readColumn(rows[0], "id"));
      const stamp = readText(readColumn(rows[0], "stamp"));

      const malformed: unknown[] = [
        { ...definition, version: 2 },
        { ...definition, version: "1" },
        { ...definition, viewType: "list" },
        { ...definition, filters: [] },
        { ...definition, columns: {} },
        { ...definition, keepVisible: "tags" },
        { ...definition, keepVisible: null },
        { ...definition, sort: {} },
        { ...definition, sort: [] },
        { ...definition, sort: [definition.sort[0], definition.sort[0]] },
        { ...definition, extra: true },
      ];

      await expect(
        run(
          `select id from public.create_crm_table_named_view('${id.TA}','crm.people','Missing',false,1,null,'{}')`,
        ),
      ).resolves.toMatchObject({ code: "22023", message: "invalid_view" });

      for (const bad of malformed) {
        const createPayload = JSON.stringify({ definition: bad });

        await expect(
          run(
            `select id from public.create_crm_table_named_view('${id.TA}','crm.people','Bad',false,1,null,'${createPayload}')`,
          ),
        ).resolves.toMatchObject({ code: "22023", message: "invalid_view" });

        const updatePayload = JSON.stringify({
          definition: bad,
          expectedUpdatedAt: stamp,
        });

        await expect(
          run(
            `select id from public.update_crm_table_named_view('${id.TA}','crm.people','${own}',null,false,null,false,1,null,false,'${updatePayload}',true)`,
          ),
        ).resolves.toMatchObject({ code: "22023", message: "invalid_view" });
      }
    }));

  it("sets and unsets a personal default and rejects a replacement on delete", () =>
    seeded(async (id, as) => {
      const run = (sql: string) =>
        as("authenticated", caller(id, "US", "mS", "TA"), sql);

      const { rows } = await run(create(id.TA, "Chosen", { isDefault: true }));

      const own = readText(readColumn(rows[0], "id"));
      const stamp = readText(readColumn(rows[0], "stamp"));

      const read = () =>
        run(
          "select settings from public.crm_table_user_preferences where table_id='crm.people'",
        );

      expect((await read()).rows).toEqual([
        { settings: { activeViewId: own } },
      ]);
      expect((await run(remove(id.TA, own, randomUUID()))).code).toBe("22023");
      expect(
        (await run(rename(id.TA, own, stamp, "Renamed", false))).code,
      ).toBeNull();
      expect((await read()).rows).toEqual([{ settings: {} }]);
    }));

  it("accepts and audits only an authorized choice of a built-in view for the selected list and tenant", () =>
    seeded(async (id, as) => {
      const run = (sql: string) =>
        as("authenticated", caller(id, "US", "mS", "TA"), sql);

      const foreign = (sql: string) =>
        as("authenticated", caller(id, "UBS", "mBS", "TB"), sql);

      const system = async (tenant: string, list = people) =>
        readText(
          readColumn(
            (
              await db.query(
                `select id from ${table} where tenant_id=$1 and table_id=$2 and is_system and position=2`,
                [tenant, list],
              )
            ).rows[0],
            "id",
          ),
        );

      const choice = await system(id.TA);
      const other = await system(id.TB);
      const wrong = await system(id.TA, "crm.churches");

      const save = (tenant: string, activeViewId: string | null, extra = {}) =>
        `select settings,updated_by from public.save_crm_tenant_table_default('${tenant}','crm.people',null,false,1,'${JSON.stringify({ activeViewId, ...extra })}')`;

      expect((await run(save(id.TA, choice))).code).toBe("42501");
      await db.query(
        "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_active) values ($1,$2,$3,'staff','development',true)",
        [id.pDC, id.UBS, id.TA],
      );
      await db.query(
        "update authz.memberships set is_tenant_admin=true where id in ($1,$2)",
        [id.mS, id.mBS],
      );

      const own = readText(
        readColumn((await run(create(id.TA, "Mine"))).rows[0], "id"),
      );

      const colleague = readText(
        readColumn(
          (
            await as(
              "authenticated",
              caller(id, "UBS", "pDC", "TA"),
              create(id.TA, "Colleague"),
            )
          ).rows[0],
          "id",
        ),
      );

      await expect(run(save(id.TA, own))).resolves.toMatchObject({
        code: "42501",
        message: "view_sharing_unavailable",
      });

      for (const invalid of [colleague, other, wrong, randomUUID()]) {
        await expect(run(save(id.TA, invalid))).resolves.toMatchObject({
          code: "P0002",
          message: "Active named view not found.",
        });
      }

      for (const extra of [
        { delegatedManagerProfileIds: [id.US] },
        { columns: {} },
      ]) {
        expect((await run(save(id.TA, choice, extra))).code).toBe("22023");
      }

      expect((await run(save(id.TA, choice))).rows).toEqual([
        { settings: { activeViewId: choice }, updated_by: id.US },
      ]);
      expect((await foreign(save(id.TB, other))).rows).toEqual([
        { settings: { activeViewId: other }, updated_by: id.UBS },
      ]);
      expect((await run(save(id.TB, null))).code).toBe("42501");

      const read =
        "select settings from public.crm_table_tenant_defaults where table_id='crm.people'";

      expect((await run(read)).rows).toEqual([
        { settings: { activeViewId: choice } },
      ]);
      expect((await run(save(id.TA, null))).rows).toEqual([
        { settings: {}, updated_by: id.US },
      ]);
      expect((await foreign(read)).rows).toEqual([
        { settings: { activeViewId: other } },
      ]);

      const audit = await db.query(
        `select actor_profile_id, before_snapshot->'settings' as prior, after_snapshot->'settings' as result from public.crm_table_preference_audit_events where tenant_id=$1 and table_id='crm.people' and scope='tenant_default' order by before_snapshot->>'settings' nulls first`,
        [id.TA],
      );

      expect(audit.rows).toEqual([
        {
          actor_profile_id: id.US,
          prior: null,
          result: { activeViewId: choice },
        },
        {
          actor_profile_id: id.US,
          prior: { activeViewId: choice },
          result: {},
        },
      ]);
    }));

  async function twoWriters(
    run: (
      id: ReturnType<typeof fixtureIds>,
      a: Client,
      b: Client,
      tag: string,
    ) => Promise<void>,
  ) {
    const seed = (
      await db.query<{ tenant_id: string; user_id: string; id: string }>(
        "select tenant_id,user_id,id from authz.memberships where role='staff' and staff_role='development' and is_active order by tenant_id limit 1",
      )
    ).rows[0];

    if (!seed) {
      throw new Error("Missing seeded staff");
    }

    const id = {
      ...fixtureIds(),
      TA: seed.tenant_id,
      US: seed.user_id,
      mS: seed.id,
    };

    const clients = [
      new Client({ connectionString: ADMIN_URL }),
      new Client({ connectionString: ADMIN_URL }),
    ] as const;

    const [a, b] = clients;
    const tag = randomUUID();
    await Promise.all(clients.map((c) => c.connect()));

    try {
      await Promise.all(clients.map((client) => client.query("begin")));
      await run(id, a, b, tag);
    } finally {
      await a.query("rollback");
      await b.query("rollback");
      await Promise.all(clients.map((c) => c.end()));
      await db.query(
        `delete from ${table} where profile_id=$1 and left(name,36)=$2`,
        [id.US, tag],
      );
    }
  }

  it("waits for deletion and rejects a choice that no longer exists", () =>
    twoWriters(async (id, a, b, tag) => {
      const staff = caller(id, "US", "mS", "TA");

      const write = await db.query(
        `insert into ${table}(tenant_id,profile_id,table_id,name,settings) values($1,$2,$3,$4,$5) returning id`,
        [id.TA, id.US, people, tag, definition],
      );

      const own = readText(readColumn(write.rows[0], "id"));

      const removed = await keepAs(a, id)(
        "authenticated",
        staff,
        remove(id.TA, own),
      );

      expect(removed.code, removed.message).toBeNull();
      const blocked = await backendPid(b);

      const choosing = keepAs(b, id)(
        "authenticated",
        staff,
        choose(id.TA, own),
      );

      await waitsOn(db, blocked, await backendPid(a));
      await a.query("commit");
      await expect(choosing).resolves.toMatchObject({
        code: "P0002",
        message: "Active named view not found.",
      });
    }));

  it("serializes the last free slot between two writers without counting system views", () =>
    twoWriters(async (id, a, b, tag) => {
      const staff = caller(id, "US", "mS", "TA");

      await db.query(
        `insert into ${table}(tenant_id,profile_id,table_id,name) select $1,$2,$3,$4::text||n from generate_series(1,99) n`,
        [id.TA, id.US, people, tag],
      );

      const first = await keepAs(a, id)(
        "authenticated",
        staff,
        create(id.TA, `${tag}A`),
      );

      expect(first.code, first.message).toBeNull();
      const backendPidBefore = await backendPid(b);

      const next = keepAs(b, id)(
        "authenticated",
        staff,
        create(id.TA, `${tag}B`),
      );

      await waitsOn(db, backendPidBefore, await backendPid(a));
      await a.query("commit");
      await expect(next).resolves.toMatchObject({
        code: "PT409",
        message: "view_limit",
      });
    }));
});
