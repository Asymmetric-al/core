import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readText } from "../../../fixtures/pg-results";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  fixtureIds,
  fixtureSql,
} from "../issue-2675/harness";
import { readMembershipIds } from "./membership-ids";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("tenant status under a selected membership", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const id = readMembershipIds(fixtureIds());
  const queryAs = asRole(db, id);
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it.each(["active", "suspended", "closed"])(
    "%s: the Storage policies, under privileges this fixture grants (plain Postgres has no Storage API; tenant-status-storage.localstack.test.ts runs the migrated grants), admit the owner's folder only in an active organization, and the delete predicate alone does too (D-18, ADR 0012)",
    async (status) => {
      await db.query("begin");

      try {
        await db.query(fixtureSql(id));

        const policies = (
          await db.query<{ permissive: string; qual: string | null }>(
            `select permissive, qual from pg_policies
              where schemaname = 'storage' and tablename = 'objects'
                and cmd in ('DELETE', 'ALL')
                and roles && array['authenticated', 'public']::name[]`,
          )
        ).rows;

        const permissive = policies
          .filter((policy) => policy.permissive === "PERMISSIVE")
          .map((policy) => `(${policy.qual})`);

        expect(permissive.length).toBeGreaterThan(0);

        const deletePredicate = [
          `(${permissive.join(" or ")})`,
          ...policies
            .filter((policy) => policy.permissive === "RESTRICTIVE")
            .map((policy) => `(${policy.qual})`),
        ].join(" and ");

        await db.query(`grant usage on schema storage to authenticated;
          grant select, insert, delete on storage.objects to authenticated;
          insert into storage.objects(bucket_id,name,owner) values
            ('profiles','avatars/${id.TA}/${id.UDON}/kept.png','${id.UDON}'),
            ('profiles','avatars/${id.TB}/${id.UDON}/kept.png','${id.UDON}')`);
        await db.query("update public.tenants set status=$1 where id=$2", [
          status,
          id.TA,
        ]);

        for (const [label, tenant, live] of [
          ["TA", id.TA, status === "active"],
          ["TB", id.TB, true],
        ] as const) {
          const folder = `avatars/${tenant}/${id.UDON}`;
          const storageCaller = { sub: "UDON" };

          const synthetic = JSON.stringify({
            bucket_id: "profiles",
            name: `${folder}/synthetic.png`,
            owner: id.UDON,
          });

          const mayDelete = await queryAs(
            "authenticated",
            storageCaller,
            `select (${deletePredicate}) as may_delete
               from jsonb_populate_record(null::storage.objects, '${synthetic}'::jsonb) as objects`,
          );

          expect(mayDelete.code, mayDelete.message).toBeNull();
          expect(mayDelete.rows, `delete predicate alone in ${label}`).toEqual([
            { may_delete: live },
          ]);

          const read = await queryAs(
            "authenticated",
            storageCaller,
            `select name from storage.objects where bucket_id='profiles' and name='${folder}/kept.png'`,
          );

          expect(read.code, read.message).toBeNull();
          expect(read.rows, `Storage read in ${label}`).toEqual(
            live ? [{ name: `${folder}/kept.png` }] : [],
          );

          const upload = await queryAs(
            "authenticated",
            storageCaller,
            `insert into storage.objects(bucket_id,name,owner) values ('profiles','${folder}/new.png','${id.UDON}')`,
          );

          expect(upload.code, `Storage upload in ${label}`).toBe(
            live ? null : "42501",
          );

          const removal = await queryAs(
            "authenticated",
            storageCaller,
            `delete from storage.objects where bucket_id='profiles' and name='${folder}/kept.png' returning name`,
          );

          expect(removal.code, removal.message).toBeNull();
          expect(removal.rows, `Storage delete in ${label}`).toEqual(
            live ? [{ name: `${folder}/kept.png` }] : [],
          );
        }
      } finally {
        await db.query("rollback");
      }
    },
  );

  it.each(["active", "suspended", "closed"])(
    "applies %s across assignment, chooser, Web Studio and preamble (D-18, AL-2678: the donor is linked to its Party as the migration backfills a donor that names a profile; AL-2680: the fixture's post is approved, and the member comment read answers no row at all outside an active request organization; AL-2671: that read is post_comments_for_reader, and the donor reads their gifts through donor_own_donations, which refuses outside an active organization)",
    async (status) => {
      await db.query("begin");

      try {
        await db.query(fixtureSql(id));
        await db.query(`insert into public.posts(id,tenant_id,content,status,visibility) values ('${id.TA}','${id.TA}','Fixture','published','public');
          update public.posts set review_state='approved' where id='${id.TA}';
          insert into public.post_comments(post_id,user_id,content) values ('${id.TA}','${id.UADM}','Fixture');
          insert into public.donors(id,tenant_id,party_id,profile_id) select '${id.TA}','${id.TA}',public.donor_party_for_insert('${id.TA}',id,null,null),id from public.profiles where user_id='${id.UDON}';
          insert into public.account_links(tenant_id,user_id,party_id,linked_via) select tenant_id,profile_id,party_id,'profile_backfill' from public.donors where id='${id.TA}';
          insert into public.donations(id,tenant_id,donor_id,amount) values ('${id.TA}','${id.TA}','${id.TA}',10)`);
        await db.query("update public.tenants set status=$1 where id=$2", [
          status,
          id.TA,
        ]);

        const caller = {
          sub: "UDON",
          headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mDonA },
        };

        for (const sql of [
          "select tenant_id from public.current_user_assignments()",
          "select tenant_id from public.current_user_organizations()",
          "select authz.caller_tenant_ids() as tenant_id",
        ]) {
          const result = await queryAs("authenticated", caller, sql);
          expect(result.code).toBeNull();
          expect(
            result.rows.map((row) => readText(row.tenant_id)).sort(),
          ).toEqual((status === "active" ? [id.TA, id.TB] : [id.TB]).sort());
        }

        const assignment = await queryAs(
          "authenticated",
          caller,
          "select membership_id from authz.request_assignment()",
        );

        expect(assignment.rows).toEqual([
          { membership_id: status === "active" ? id.mDonA : null },
        ]);

        const internal = await queryAs(
          "postgres",
          caller,
          `select authz.caller_assignment('${id.TA}','donor') as assignment`,
        );

        expect(internal.rows).toEqual([
          { assignment: status === "active" ? id.mDonA : null },
        ]);

        const admin = {
          sub: "UADM",
          headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mAdm },
        };

        const command = await queryAs(
          "tenant_guard",
          admin,
          `select (tenant_guard.begin_human_command('${id.TA}','people.manage_members')).assignment_id`,
        );

        expect(command.code).toBe(status === "active" ? null : "42501");

        const staffGifts = await queryAs(
          "authenticated",
          admin,
          `select id from public.donations where id='${id.TA}'`,
        );

        expect(staffGifts.code, staffGifts.message).toBeNull();
        expect(staffGifts.rows).toEqual(
          status === "active" ? [{ id: id.TA }] : [],
        );

        const ownGifts = await queryAs(
          "authenticated",
          caller,
          "select gift ->> 'id' as id from jsonb_array_elements(public.donor_own_donations()) as gift",
        );

        expect(ownGifts.code, ownGifts.message).toBe(
          status === "active" ? null : "42501",
        );
        expect(ownGifts.rows).toEqual(
          status === "active" ? [{ id: id.TA }] : [],
        );

        const memberships = await queryAs(
          "authenticated",
          caller,
          `select tenant_id from public.current_user_memberships('${id.TA}')`,
        );

        expect(memberships.code, memberships.message).toBeNull();
        expect
          .soft(memberships.rows)
          .toEqual(status === "active" ? [{ tenant_id: id.TA }] : []);

        const authors = await queryAs(
          "authenticated",
          caller,
          `select author_name as display_name from public.post_comments_for_reader('${id.TA}')`,
        );

        expect(authors.code, authors.message).toBeNull();
        expect(authors.rows).toEqual(
          status === "active" ? [{ display_name: "Blair Admin" }] : [],
        );
      } finally {
        await db.query("rollback");
      }
    },
  );

  it("current_user_memberships answers nothing for a revoked row", async () => {
    await db.query("begin");

    try {
      await db.query(fixtureSql(id));

      const caller = {
        sub: "UDON",
        headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mDonA },
      };

      const read = () =>
        queryAs(
          "authenticated",
          caller,
          `select tenant_id from public.current_user_memberships('${id.TA}')`,
        );

      expect((await read()).rows).toEqual([{ tenant_id: id.TA }]);
      await db.query(
        "update authz.memberships set revoked_at = now() where id = $1",
        [id.mDonA],
      );
      const revoked = await read();
      expect(revoked.code, revoked.message).toBeNull();
      expect(revoked.rows).toEqual([]);
    } finally {
      await db.query("rollback");
    }
  });

  it.each([
    ["revoked", "revoked_at = now()"],
    ["deactivated", "is_active = false"],
  ])(
    "current_user_memberships leaves out a %s row of a caller who still holds a live row in that organization",
    async (_state, change) => {
      await db.query("begin");

      try {
        await db.query(fixtureSql(id));

        const caller = {
          sub: "UFC",
          headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mFin },
        };

        const read = () =>
          queryAs(
            "authenticated",
            caller,
            `select staff_role from public.current_user_memberships('${id.TA}') order by staff_role`,
          );

        const before = await read();
        expect(before.code, before.message).toBeNull();
        expect(before.rows).toEqual([
          { staff_role: "finance" },
          { staff_role: "member_care" },
        ]);
        await db.query(`update authz.memberships set ${change} where id = $1`, [
          id.mCare,
        ]);
        const after = await read();
        expect(after.code, after.message).toBeNull();
        expect(after.rows).toEqual([{ staff_role: "finance" }]);
      } finally {
        await db.query("rollback");
      }
    },
  );
});
