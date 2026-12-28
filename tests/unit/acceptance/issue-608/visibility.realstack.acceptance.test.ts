import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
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

      await db.query("update parties set public_alias=null where id=$1", [
        worker,
      ]);
      await expect(read(list(giver))).resolves.toMatchObject([
        { to_name: "Name withheld" },
      ]);
      await db.query(
        "update parties set security_level='restricted',security_level_source='manual' where id=$1",
        [giver],
      );

      for (const who of ["finance", "administrator", "care"] as const) {
        await expect(read(list(giver), who)).resolves.toEqual([]);
        await expect(read(list(worker), who)).resolves.toEqual([]);
      }
    }));

  it("leaves identical visible rows, counts and page boundaries for an anonymous legacy gift", () =>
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
});
