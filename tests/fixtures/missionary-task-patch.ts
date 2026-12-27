import { randomUUID } from "node:crypto";
import type pg from "pg";
import { expect } from "vitest";

export async function exerciseMovedDonorPatch(
  db: pg.Client,
  elsewhere: boolean,
  transport: "sql" | "http",
  update: (
    scope: { person: string; tenant: string; assignment: string; task: string },
    patch: { title?: string; donor_id?: string | null },
  ) => Promise<{ title: string; donor_id: string | null }>,
  existingPersonId?: string,
) {
  const tenant = "00000000-0000-0000-0000-000000000001";
  const otherTenant = "00000000-0000-0000-0000-000000000002";
  const person = existingPersonId ?? randomUUID();
  const owner = randomUUID();
  const assignment = randomUUID();
  const moved = randomUUID();
  const replacement = randomUUID();
  const task = randomUUID();
  const workerParty = randomUUID();
  const worker = randomUUID();
  const scope = { person, tenant, assignment, task };
  await db.query("begin");

  try {
    await (existingPersonId
      ? db.query("insert into auth.users(id) values ($1)", [owner])
      : db.query("insert into auth.users(id) values ($1),($2)", [
          person,
          owner,
        ]));

    await db.query(
      "insert into authz.memberships(id,tenant_id,user_id,role) values ($1,$2,$3,'missionary')",
      [assignment, tenant, person],
    );

    if (elsewhere) {
      await db.query(
        "insert into authz.memberships(tenant_id,user_id,role) values ($1,$2,'donor')",
        [otherTenant, person],
      );
    }

    // D-18, AL-2678 (WP5 rest part C): the workspace's routes find the
    // person's worker row through their account link; the released
    // handler the SQL transport calls reads by profile and ignores both.
    await db.query(
      "insert into public.parties(id,tenant_id,display_name) values ($1,$2,'Fixture worker')",
      [workerParty, tenant],
    );
    await db.query(
      "insert into public.missionaries(id,tenant_id,party_id,profile_id,legal_entity_id) select $4,$1,$2,$3,(select id from public.legal_entities where tenant_id=$1 order by id limit 1)",
      [tenant, workerParty, person, worker],
    );
    await db.query(
      "insert into public.account_links(tenant_id,user_id,party_id,linked_via) values ($1,$2,$3,'invitation')",
      [tenant, person, workerParty],
    );

    const assigned = await db.query(
      "insert into public.donors(id,tenant_id,party_id,missionary_id,ministry_assignment_id,giving_preferences) values ($1,$3,public.donor_party_for_insert($3,null,null,null),$4,$6,$5),($2,$3,public.donor_party_for_insert($3,null,null,null),$4,$6,$5) returning ministry_assignment_id",
      [
        moved,
        replacement,
        tenant,
        person,
        { defaultAnonymousToRecipient: false },
        worker,
      ],
    );

    expect(assigned.rows).toEqual([
      { ministry_assignment_id: worker },
      { ministry_assignment_id: worker },
    ]);
    await db.query(
      "insert into public.missionary_tasks(id,donor_id,missionary_id,ministry_assignment_id,title,tenant_id) values ($1,$2,$3,$5,'original',$4)",
      [task, moved, person, tenant, worker],
    );

    const reassigned = await db.query(
      "update public.donors set missionary_id=$1, ministry_assignment_id=null where id=$2 returning ministry_assignment_id",
      [owner, moved],
    );

    expect(reassigned.rows).toEqual([{ ministry_assignment_id: null }]);

    if (transport === "http") {
      await db.query("commit");
    }
  } catch (error) {
    await db.query("rollback");
    throw error;
  }

  const check = async (
    patch: Parameters<typeof update>[1],
    title: string,
    visible: string | null,
    stored: string | null,
  ) => {
    const result = await update(scope, patch);
    expect(result).toMatchObject({ title, donor_id: visible });
    expect(
      (
        await db.query(
          "select title, donor_id from public.missionary_tasks where id=$1",
          [task],
        )
      ).rows,
    ).toEqual([{ title, donor_id: stored }]);
  };

  try {
    await check({ title: "edited" }, "edited", null, moved);
    await check({ title: "echoed", donor_id: null }, "echoed", null, moved);
    await check({ donor_id: replacement }, "echoed", replacement, replacement);
    await check({ donor_id: null }, "echoed", null, null);
  } finally {
    if (transport === "sql") {
      await db.query("rollback");
    } else {
      await db.query("delete from public.missionary_tasks where id=$1", [task]);

      const parties = await db.query<{ party_id: string }>(
        "select party_id from public.donors where id in ($1,$2)",
        [moved, replacement],
      );

      await db.query("delete from public.donors where id in ($1,$2)", [
        moved,
        replacement,
      ]);
      await db.query("delete from public.parties where id = any($1::uuid[])", [
        parties.rows.map((row) => row.party_id),
      ]);
      await db.query("delete from public.account_links where user_id=$1", [
        person,
      ]);
      await db.query("delete from public.missionaries where profile_id=$1", [
        person,
      ]);
      await db.query("delete from public.parties where id=$1", [workerParty]);
      await db.query(
        "delete from authz.memberships where user_id=$1 and tenant_id in ($2,$3)",
        [person, tenant, otherTenant],
      );

      await (existingPersonId
        ? db.query("delete from auth.users where id = $1", [owner])
        : db.query("delete from auth.users where id in ($1,$2)", [
            person,
            owner,
          ]));
    }
  }
}
