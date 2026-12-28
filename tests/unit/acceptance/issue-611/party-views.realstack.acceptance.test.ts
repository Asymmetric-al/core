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
  extra: { visibility?: string; definition?: typeof definition } = {},
) {
  const payload = JSON.stringify({ definition, ...extra });

  return `select id,settings,updated_at::text stamp from public.create_crm_table_named_view('${tenant}','crm.people','${name}',false,1,null,'${payload}')`;
}

function remove(tenant: string, id: string) {
  return `select public.delete_crm_table_named_view('${tenant}','crm.people','${id}',null) result`;
}

function rename(tenant: string, id: string, stamp: string) {
  return `select name from public.update_crm_table_named_view('${tenant}','crm.people','${id}','Renamed',true,null,false,1,null,false,'{"expectedUpdatedAt":"${stamp}"}',true)`;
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

  it("deletes the system rows along with their organization", () =>
    rollback(async () => {
      const id = randomUUID();
      await db.query(
        "insert into public.tenants(id,name,slug) values($1::uuid,'Views',$1::uuid::text)",
        [id],
      );

      const rows = () =>
        db.query(`select id from ${table} where tenant_id=$1`, [id]);

      expect((await rows()).rowCount).toBe(15);
      await db.query("delete from public.tenants where id=$1", [id]);
      expect((await rows()).rowCount).toBe(0);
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

  it("refuses sharing, board definitions and tenant defaults at the database boundary", () =>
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

  it("serializes the last free slot between two writers without counting system views", async () => {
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

    const staff = caller(id, "US", "mS", "TA");

    const clients = [
      new Client({ connectionString: ADMIN_URL }),
      new Client({ connectionString: ADMIN_URL }),
    ] as const;

    const [a, b] = clients;
    const tag = randomUUID();
    await Promise.all(clients.map((c) => c.connect()));

    try {
      await db.query(
        `insert into ${table}(tenant_id,profile_id,table_id,name) select $1,$2,$3,$4::text||n from generate_series(1,99) n`,
        [id.TA, id.US, people, tag],
      );
      await Promise.all(clients.map((c) => c.query("begin")));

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
    } finally {
      await a.query("rollback");
      await b.query("rollback");
      await Promise.all(clients.map((c) => c.end()));
      await db.query(
        `delete from ${table} where profile_id=$1 and left(name,36)=$2`,
        [id.US, tag],
      );
    }
  });
});
