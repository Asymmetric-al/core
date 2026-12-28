import { describe, expect, it, test } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  caller,
  fixtureIds,
  fixtureSql,
  keepAs,
} from "../issue-2678/harness";
import { denied, migrated, party } from "../issue-570/harness";
import { added, commands } from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const tables = ["crm_relationship_types", "crm_relationships"];

describe.skipIf(!ADMIN_URL)("AL-607 isolation", () => {
  const { db, rollback } = migrated();

  it("allows only guard inserts and four update columns and no application DELETE or TRUNCATE", () =>
    rollback(async () => {
      for (const role of [
        "authenticated",
        "service_role",
        "tenant_guard",
        "anon",
      ]) {
        await db.query(`set local role ${role}`);

        for (const table of tables) {
          for (const action of ["delete from", "truncate"]) {
            await denied(db, "42501", `${action} public.${table}`);
          }

          const rights = await db.query<{
            attname: string;
            read: boolean;
            add: boolean;
            edit: boolean;
          }>(
            `select attname,has_column_privilege($1,attrelid,attnum,'SELECT') as read,
          has_column_privilege($1,attrelid,attnum,'INSERT') as add,has_column_privilege($1,attrelid,attnum,'UPDATE') as edit
          from pg_attribute where attrelid=$2::regclass and attnum>0 and not attisdropped`,
            [role, `public.${table}`],
          );

          const write =
            role === "tenant_guard" && table === "crm_relationships";

          expect(rights.rows).toHaveLength(12);

          for (const row of rights.rows) {
            expect(row).toMatchObject({
              read: ["authenticated", "tenant_guard"].includes(role),
              add: write,
              edit:
                write &&
                [
                  "relationship_role",
                  "is_primary",
                  "ended_at",
                  "updated_at",
                ].includes(row.attname),
            });
          }
        }

        await db.query("reset role");
      }
    }));

  it("keeps all three cores internal, running with the guard's own privileges", async () => {
    const names = [
      "add_crm_relationship",
      "change_crm_relationship_role",
      "end_crm_relationship",
    ];

    expect(
      (
        await db.query(
          `select proname,pronamespace::regnamespace::text as schema,prosecdef,proacl::text from pg_proc
      where proname=any($1) order by proname`,
          [names],
        )
      ).rows,
    ).toEqual(
      names.map((proname) => ({
        proname,
        schema: "tenant_guard",
        prosecdef: false,
        proacl: "{postgres=X/postgres,tenant_guard=X/postgres}",
      })),
    );
  });

  it("reads and writes in both directions only within the selected organization, even with extra grants", () =>
    rollback(async () => {
      const id = fixtureIds();
      await db.query(fixtureSql(id));

      const as = keepAs(db, id);

      const sides = [
        {
          tenant: id.TA,
          user: id.US,
          worker: id.pMA,
          staff: caller(id, "US", "mS", "TA"),
          donor: caller(id, "UDA", "mDA", "TA"),
        },
        {
          tenant: id.TB,
          user: id.UBS,
          worker: id.pMB,
          staff: caller(id, "UBS", "mBS", "TB"),
          donor: caller(id, "UDA", "mDAB", "TB"),
        },
      ] as const;

      const edges = new Map<string, string>();

      for (const side of sides) {
        const other = await party(db, "person", side.tenant);

        const { relationshipId } = added.parse(
          await commands(db, side.tenant, side.user).add(
            "family",
            side.worker,
            other,
            "child",
          ),
        );

        edges.set(side.tenant, relationshipId);
      }

      for (const elevated of [false, true]) {
        for (const table of tables) {
          const name = `public.${table}`;
          const query = `select distinct tenant_id from ${name}`;

          if (elevated) {
            await db.query(
              `grant all on ${name} to anon,authenticated,tenant_guard`,
            );
          }

          for (const [home, foreign] of [
            [sides[0], sides[1]],
            [sides[1], sides[0]],
          ] as const) {
            await expect(
              as("authenticated", home.staff, query),
            ).resolves.toMatchObject({
              code: null,
              rows: [{ tenant_id: home.tenant }],
            });
            await expect(
              as("authenticated", home.donor, query),
            ).resolves.toMatchObject({ code: null, rows: [] });
            await expect(as("anon", {}, query)).resolves.toMatchObject(
              elevated ? { code: null, rows: [] } : { code: "42501" },
            );
            const guard = commands(db, home.tenant, home.user);
            const other = edges.get(foreign.tenant);

            if (!other) {
              throw new Error("Missing foreign edge");
            }

            await expect(
              guard.add("family", home.worker, foreign.worker, "parent"),
            ).resolves.toEqual({ outcome: "unknown_party" });
            await expect(guard.change(other, "sibling")).resolves.toEqual({
              outcome: "unknown_relationship",
            });
            await expect(guard.end(other)).resolves.toEqual({
              outcome: "unknown_relationship",
            });
            await db.query("set local role tenant_guard");
            expect((await db.query(query)).rows).toEqual([
              { tenant_id: home.tenant },
            ]);
            await denied(
              db,
              "42501",
              `insert into ${name}(tenant_id) values ($1)`,
              [foreign.tenant],
            );
            await db.query("reset role");

            for (const role of ["tenant_guard", "authenticated"]) {
              const permitted =
                elevated ||
                (role === "tenant_guard" && table === "crm_relationships");

              await db.query(
                "select set_config('app.current_tenant_id',$1,true)",
                [home.tenant],
              );
              await expect(
                as(
                  role,
                  home.staff,
                  `update ${name} set updated_at=now() where tenant_id='${foreign.tenant}' returning id`,
                ),
              ).resolves.toMatchObject(
                permitted ? { code: null, rows: [] } : { code: "42501" },
              );
            }
          }
        }
      }

      expect(
        (
          await db.query(
            "select relationship_role, ended_at from crm_relationships where tenant_id in ($1,$2)",
            [id.TA, id.TB],
          )
        ).rows,
      ).toEqual(
        Array.from({ length: 2 }, () => ({
          relationship_role: "child",
          ended_at: null,
        })),
      );
    }));

  it("will not delete an organization with an ended relationship", () =>
    rollback(async () => {
      const tenant = (
        await db.query<{ id: string }>(
          "insert into tenants(name,slug) values ('Retain',gen_random_uuid()::text) returning id",
        )
      ).rows[0]?.id;

      if (!tenant) {
        throw new Error("Missing tenant");
      }

      const a = await party(db, "person", tenant);
      const b = await party(db, "person", tenant);
      await db.query(
        `insert into crm_relationships(tenant_id,from_party_id,to_party_id,relationship_type_id,relationship_role,staff_from,ended_at)
      select tenant_id,$2,$3,id,'parent',false,now() from crm_relationship_types where tenant_id=$1 and key='family'`,
        [tenant, a, b],
      );
      await denied(
        db,
        "23503",
        "delete from tenants where id=$1",
        [tenant],
        "crm_relationships_type_fk",
      );
      await db.query("set local session_replication_role=replica");
      await denied(
        db,
        "23503",
        "delete from tenants where id=$1",
        [tenant],
        "crm_relationships_tenant_fk",
      );
      await db.query("set local session_replication_role=origin");
      expect(
        (
          await db.query("select 1 from crm_relationships where tenant_id=$1", [
            tenant,
          ])
        ).rows,
      ).toHaveLength(1);
      expect(
        (
          await db.query(
            "select 1 from crm_relationship_types where tenant_id=$1",
            [tenant],
          )
        ).rows,
      ).toHaveLength(7);
    }));
});
