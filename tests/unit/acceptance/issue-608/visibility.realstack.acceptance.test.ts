import { randomUUID } from "node:crypto";
import { assert, describe, expect, it, test } from "vitest";
import { party } from "../issue-570/harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import {
  giver,
  worker,
  id,
  tenant,
  graph,
  legacy,
  links,
  list,
} from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-608 visibility before pagination", () => {
  const { db, read, run, setup } = graph();

  it("never reads giving without detail access, even if an unrestricted gift exists", () =>
    setup(async () => {
      await links(db);
      await legacy(db);

      const other = await read(
        list(giver, { types: ["household_member", "org_contact", "family"] }),
      );

      expect(other).toHaveLength(3);
      await expect(read(list(giver))).resolves.toHaveLength(4);
      await db.query(
        `create or replace function authz.assignment_capabilities(p_assignment_id uuid) returns text[] language sql stable parallel safe set search_path='' as $$ select array['admin.crm.manage'] $$`,
      );

      const access = async () =>
        (
          await db.query<{
            relname: string;
            reads: string;
          }>(`select relname, (seq_tup_read+idx_tup_fetch)::text reads from pg_stat_xact_user_tables
where relname in ('donations','posted_gifts','donor_pledges','recurring_groups') order by relname`)
        ).rows;

      const before = await access();
      expect(before).toHaveLength(4);
      await expect(read(list(giver))).resolves.toEqual(other);
      await expect(
        read(list(worker, { types: ["supports"] })),
      ).resolves.toEqual([]);
      await expect(access()).resolves.toEqual(before);
    }));

  it("hides protected givers from everyone and searches the displayed worker alias only", () =>
    setup(async () => {
      await legacy(db);
      await db.query(
        "update parties set security_level='restricted',security_level_source='manual',public_alias='Visible alias' where id=$1",
        [worker],
      );

      for (const who of ["finance", "administrator", "care"] as const) {
        await expect(
          read(list(giver, { term: "visible ALIAS" }), who),
        ).resolves.toMatchObject([{ to_name: "Visible alias" }]);
        await expect(
          read(list(giver, { term: "otherWorkerRecord" }), who),
        ).resolves.toEqual([]);
      }

      await db.query("set local session_replication_role=replica");
      await db.query(
        "update parties set public_alias=null, security_level_source='unreviewed_default' where id=$1",
        [worker],
      );
      await db.query("set local session_replication_role=origin");
      await expect(read(list(giver))).resolves.toMatchObject([
        { to_name: "Name withheld" },
      ]);
      await db.query(
        "update parties set security_level='restricted',security_level_source='manual',public_alias='Withheld giver' where id=$1",
        [giver],
      );

      for (const who of ["finance", "administrator", "care"] as const) {
        await expect(read(list(giver), who)).resolves.toEqual([]);
        await expect(read(list(worker), who)).resolves.toEqual([]);
      }
    }));

  it("leaves identical visible rows, counts and page boundaries for an anonymous legacy gift from before the identity constraint", () =>
    setup(async () => {
      await links(db);
      const before = await read(list(giver));
      await legacy(db, giver, worker, 0, true);
      await expect(read(list(giver))).resolves.toEqual(before);
      await expect(read(list(giver, { limit: 1 }))).resolves.toEqual(
        before.slice(0, 2),
      );

      for (const role of ["finance", "administrator"] as const) {
        await expect(
          read(list(giver, { types: ["supports"] }), role),
        ).resolves.toMatchObject([
          { from_party_id: giver, to_party_id: worker },
        ]);
      }
    }));

  it(
    "keeps the entire worker list unchanged by a sealed case and private note",
    () =>
      setup(async () => {
        await links(db);
        await legacy(db);
        await expect(
          read("select authz.assignment_holds('care.access') allowed"),
        ).resolves.toEqual([{ allowed: true }]);

        async function snapshot() {
          const rows = [];

          for (const who of ["care", "finance"] as const) {
            const first = await read(list(worker, { limit: 1 }), who);
            expect(first).toHaveLength(2);
            rows.push(first);

            for (const options of [
              { types: ["family"] },
              { types: ["supports"] },
              { term: "sealedmarker" },
              { sort: "type", descending: true },
              { state: "all" },
              { state: "ended" },
            ]) {
              rows.push(await read(list(worker, options), who));
            }

            rows.push(
              await read(`select count(*) from (${list(worker)}) page`, who),
            );

            const [cursor] = await read(
              `select edge_key,started_at::text from (${list(worker, { limit: 1 })}) page limit 1`,
              who,
            );

            assert.isDefined(cursor);
            rows.push(
              await read(
                list(worker, {
                  key: String(cursor.edge_key),
                  value: String(cursor.started_at),
                  limit: 1,
                }),
                who,
              ),
            );
          }

          return rows;
        }

        const before = await snapshot();
        await db.query(
          `with sealed as (
      insert into private.sealed_care_cases(tenant_id,missionary_id,request_id,purpose,created_by)
      values($1,$2,gen_random_uuid(),'sealedmarker case',$3) returning id
    ) insert into private.sealed_care_entries(tenant_id,case_id,request_id,entry_no,author_user_id,author_name_snapshot,content)
    select $1,id,gen_random_uuid(),1,$3,'Case owner','sealedmarker private note' from sealed`,
          [tenant, worker, id.care],
        );
        await expect(snapshot()).resolves.toEqual(before);
      }),
    30_000,
  );

  it("checks staff assignment, capability and organization, with no hint about a foreign party", () =>
    setup(async () => {
      await legacy(db);

      for (const role of [
        "donor",
        "worker",
        "foreignStaff",
        "foreignStaffNamingThisOrganization",
        "donorNamingStaffAssignment",
      ] as const) {
        expect((await run(list(giver), role)).code).toBe("42501");
      }

      expect(
        (await run(list(giver, { tenantId: id.otherOrganization }))).code,
      ).toBe("42501");
      await expect(
        read(list(giver, { tenantId: id.otherOrganization }), "foreignStaff"),
      ).resolves.toEqual([]);
      await expect(read(list(randomUUID()))).resolves.toEqual([]);
      await expect(read(list(null, { types: ["supports"] }))).resolves.toEqual(
        [],
      );
      await db.query(
        `create or replace function authz.assignment_capabilities(p_assignment_id uuid) returns text[] language sql stable parallel safe set search_path='' as $$ select array['contributions.view_detail'] $$`,
      );
      expect((await run(list(giver, { tenantId: tenant }))).code).toBe("42501");
    }));

  it(
    "omits family and household links from either end before filling a page for every staff reader",
    () =>
      setup(async () => {
        const { home } = await links(db);
        const sibling = await party(db, "person", tenant);
        await db.query(
          "insert into household_members(tenant_id,household_id,member_party_id,role) values($1,$2,$3,'child')",
          [tenant, home, sibling],
        );
        await db.query(
          "update crm_relationships set relationship_role='spouse' where tenant_id=$1",
          [tenant],
        );
        await db.query(
          `insert into crm_relationships(tenant_id,from_party_id,to_party_id,relationship_type_id,staff_from,relationship_role)
select tenant_id,$2,$3,id,false,'field_leader' from crm_relationship_types where tenant_id=$1 and key='reports_to'`,
          [tenant, giver, worker],
        );

        const protect = async (target: string, level: string) => {
          await db.query(
            "update parties set security_level=$1,security_level_source='manual',public_alias='Safe alias' where tenant_id=$2 and id=$3",
            [level, tenant, target],
          );
        };

        await protect(giver, "sensitive");
        await expect(read(list(giver))).resolves.toHaveLength(4);
        const other = await read(list(sibling));

        for (const level of ["restricted", "high_risk"]) {
          await protect(giver, level);

          for (const who of ["care", "administrator", "finance"] as const) {
            await expect(read(list(home), who)).resolves.toEqual(other);
            await expect(read(list(worker), who)).resolves.toMatchObject([
              { type_key: "reports_to", from_name: "Safe alias" },
            ]);
            const options = { sort: "type", limit: 1 };
            const page = await read(list(giver, options), who);
            assert.isDefined(page[0]);
            expect(page).toMatchObject([
              { type_key: "org_contact", from_name: "Safe alias" },
              { type_key: "reports_to", from_name: "Safe alias" },
            ]);
            await expect(
              read(
                list(giver, {
                  ...options,
                  key: String(page[0].edge_key),
                  value: String(page[0].type_label),
                }),
                who,
              ),
            ).resolves.toEqual(page.slice(1));
            await expect(
              read(list(null, { types: ["family", "household_member"] }), who),
            ).resolves.toEqual(other);
          }

          await protect(giver, "standard");
          await protect(worker, level);
          await protect(home, level);

          for (const who of ["care", "administrator", "finance"] as const) {
            await expect(
              read(list(giver, { types: ["family", "household_member"] }), who),
            ).resolves.toEqual([]);
            await expect(read(list(home), who)).resolves.toEqual([]);
            await expect(read(list(worker), who)).resolves.toMatchObject([
              { type_key: "reports_to", to_name: "Safe alias" },
            ]);
          }

          await protect(worker, "standard");
          await protect(home, "standard");
        }
      }),
    30_000,
  );
});
