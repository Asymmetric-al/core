import { randomUUID } from "node:crypto";
import path from "node:path";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Arguments } from "../issue-2552/harness";
import { addMember, callAs } from "../issue-2557/real-world";
import type { Member } from "../issue-2557/real-world";
import { ADMIN_URL, backendPid, migration } from "../issue-2678/harness";
import { openMailReplay } from "../issue-2681/wp8b-mail-migration-replay";
import { blockedOrSettled } from "../shared/postgres";
import { A, household, party, worker } from "./harness";
import { command, createHousehold, idOf, refused } from "./commands";

const files = ["al570_household_commands", "al570_organization_commands"].map(
  (s) => path.basename(migration(s)),
);

const catalog = `select entry from (
  select concat(oid::regprocedure,proowner,proacl,md5(pg_get_functiondef(oid))) as entry from pg_proc
   where pronamespace in ('tenant_guard'::regnamespace,'public'::regnamespace,'private'::regnamespace) and prokind='f'
  union all select concat(attrelid::regclass,attname,attacl) from pg_attribute where attacl is not null
  union all select concat(oid::regclass,relacl) from pg_class where relacl is not null
  union all select concat(nspname,nspacl) from pg_namespace where nspacl is not null
 ) t order by entry collate "C"`;

const constraint = `select pg_get_constraintdef(oid),convalidated from pg_constraint
 where conrelid='crm_audit_events'::regclass and conname='crm_audit_events_fields_check'`;

describe.skipIf(!ADMIN_URL)("AL-570 concurrent commands and rollback", () => {
  let replay: Awaited<ReturnType<typeof openMailReplay>>;
  let db: Client;
  let first: Client;
  let late: Client;
  let second: Member;
  let before: unknown;
  let after: unknown;

  const read = async (sql: string) =>
    (await db.query<{ entry: string }>(sql)).rows;

  beforeAll(async () => {
    replay = await openMailReplay(ADMIN_URL, files[0]);
    db = new Client({ connectionString: replay.url });
    first = new Client({ connectionString: replay.url });
    late = new Client({ connectionString: replay.url });
    await Promise.all([db.connect(), first.connect(), late.connect()]);
    before = await read(catalog);

    for (const f of files) {
      replay.apply(f);
    }

    after = await read(catalog);
    await db.query(
      "insert into tenants(id,name,slug) values($1,'Local','commands') on conflict(id) do nothing",
      [A],
    );
    await db.query(
      "insert into legal_entities(tenant_id,name,country_code,currency,legal_name) select $1,'Local','US','usd','Local' where not exists (select from legal_entities where tenant_id=$1)",
      [A],
    );
    await addMember(db, A);
    second = await addMember(db, A);
  }, 160_000);

  afterEach(async () => {
    await Promise.all([
      db.query("rollback"),
      first.query("rollback"),
      late.query("rollback"),
    ]);
  });

  afterAll(async () => {
    await Promise.all([db?.end(), first?.end(), late?.end()]);
    await replay?.close();
  });

  const racing = async (name: string, args: Arguments) => {
    const holder = await backendPid(first);
    const waiter = await backendPid(late);
    await late.query("begin");
    const answer = callAs(late, second, name, { p_tenant_id: A, ...args });
    await expect(blockedOrSettled(db, answer, waiter, holder)).resolves.toBe(
      true,
    );
    await first.query("commit");

    return await answer;
  };

  const join = (p_household_id: string, p_person_id: string) => ({
    p_household_id,
    p_person_id,
  });

  it("lets only one of two households take a person", async () => {
    const home = await household(db);
    const other = await household(db);
    const person = await party(db);
    await first.query("begin");
    idOf(
      await command(first, "add_crm_household_member", join(home, person)),
      "membershipId",
    );
    await expect(
      racing("add_crm_household_member", join(other, person)),
    ).resolves.toEqual({
      data: { ...refused("already_in_household", person), householdId: home },
    });
  });

  it("locks the smaller UUID first even when two people are supplied in opposite orders", async () => {
    const high = "ffffffff-0000-4000-8000-000000000001";
    const low = "00000000-0000-4000-8000-000000000001";
    await db.query(
      "insert into parties(tenant_id,id,display_name) values($1,$2,'First'),($1,$3,'Second')",
      [A, high, low],
    );
    await db.query("begin");
    await db.query("select id from parties where id=$1 for update", [low]);
    await first.query(
      "begin; set local enable_indexscan=off; set local enable_bitmapscan=off",
    );
    await late.query("begin");
    const holder = await backendPid(db);
    const firstPid = await backendPid(first);
    const latePid = await backendPid(late);
    const creating = createHousehold(first, [high, low]);
    await expect(
      blockedOrSettled(db, creating, firstPid, holder),
    ).resolves.toBe(true);
    await expect(
      late.query("select id from parties where id=$1 for update nowait", [
        high,
      ]),
    ).resolves.toMatchObject({ rowCount: 1 });
    await late.query("rollback; begin");

    const joining = callAs(late, second, "create_crm_household", {
      p_tenant_id: A,
      p_operation_id: randomUUID(),
      p_household: {
        name: "Second household",
        members: [{ party_id: low }, { party_id: high }],
      },
    });

    await expect(
      blockedOrSettled(db, joining, latePid, firstPid),
    ).resolves.toBe(true);
    await db.query("commit");
    const home = idOf(await creating, "householdId");
    await first.query("commit");
    await expect(joining).resolves.toEqual({
      data: { ...refused("already_in_household", low), householdId: home },
    });
  });

  it.each(["archived", "merged"])(
    "rechecks a household that was %s during the wait",
    async (mode) => {
      const home = await household(db);
      const target = await household(db);
      const person = await party(db);
      await first.query("begin");
      await first.query(
        "update parties set lifecycle_status=case when $2='archived' then 'archived' else 'active' end, merged_into_party_id=case when $2='merged' then $3::uuid end where id=$1",
        [home, mode, target],
      );
      await expect(
        racing("add_crm_household_member", join(home, person)),
      ).resolves.toEqual({ data: refused("record_closed") });
      expect(
        (
          await late.query(
            "select id from household_members where member_party_id=$1",
            [person],
          )
        ).rows,
      ).toEqual([]);
    },
  );

  it("lets the worker assignment win before classification", async () => {
    const id = await party(db);
    await first.query("begin");
    await first.query(worker, [id, A]);
    await expect(
      racing("set_crm_party_kind", { p_party_ids: `{${id}}`, p_kind: "org" }),
    ).resolves.toEqual({
      data: {
        outcome: "done",
        records: [{ partyId: id, ...refused("kind_is_set") }],
      },
    });
  });

  it("ends the same membership and records the event only once", async () => {
    const home = await household(db);
    const person = await party(db);
    await first.query("begin");

    const id = idOf(
      await command(first, "add_crm_household_member", join(home, person)),
      "membershipId",
    );

    await first.query("commit; begin");
    const args = { p_membership_id: id };
    await expect(
      command(first, "end_crm_household_member", args),
    ).resolves.toEqual({ outcome: "changed", headCleared: false });
    await expect(racing("end_crm_household_member", args)).resolves.toEqual({
      data: { outcome: "unchanged" },
    });
    expect(
      (
        await late.query(
          "select id from crm_audit_events where operation='household.member_end' and resource_id=$1",
          [id],
        )
      ).rows,
    ).toHaveLength(1);
  });

  it("restores the catalog and create_person exactly, keeps facts and replays the used receipts", async () => {
    const person = await party(db);
    const operation = randomUUID();

    const org = {
      p_operation_id: randomUUID(),
      p_organization: { name: "Association" },
    };

    await db.query("begin");

    const home = idOf(
      await createHousehold(db, [person], {}, operation),
      "householdId",
    );

    const id = idOf(
      await command(db, "create_crm_organization", org),
      "organizationId",
    );

    await db.query("commit");
    const wider = await read(constraint);
    const events = "select id::text as entry from crm_audit_events order by id";
    const kept = await read(events);

    for (const f of files.toReversed()) {
      replay.apply(`rollback_${f}`);
    }

    await expect(read(catalog)).resolves.toEqual(before);
    await expect(read(constraint)).resolves.toEqual(wider);

    for (const f of files) {
      replay.apply(f);
    }

    await expect(read(catalog)).resolves.toEqual(after);
    await expect(read(constraint)).resolves.toEqual(wider);
    await db.query("begin");
    await expect(createHousehold(db, [person], {}, operation)).resolves.toEqual(
      { outcome: "added", householdId: home, repeated: true, state: "present" },
    );
    await expect(command(db, "create_crm_organization", org)).resolves.toEqual({
      outcome: "added",
      organizationId: id,
      repeated: true,
      state: "present",
    });
    await expect(read(events)).resolves.toEqual(kept);
  });
});
