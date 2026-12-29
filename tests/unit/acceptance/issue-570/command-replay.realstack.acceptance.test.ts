import { readRowId } from "../../../fixtures/pg-results";
import {
  giftIntake,
  pay,
  person as giftGiver,
  requiredFixture,
  seedTwoTenants,
  uniqueEmail,
} from "../issue-2681/wp8a-rest1-harness";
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
import { A, household, kindOf, party, worker } from "./harness";
import {
  bindImportedDonor,
  command,
  createHousehold,
  idOf,
  refused,
} from "./commands";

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

  it("waits for a concurrent donor type edit and ignores the post-migration change", async () => {
    const person = await party(db);
    await db.query("insert into donors(tenant_id,party_id) values ($1,$2)", [
      A,
      person,
    ]);

    await first.query("begin");
    await first.query(
      "update donors set type='church' where tenant_id=$1 and party_id=$2",
      [A, person],
    );

    const reply = await racing("create_crm_household", {
      p_operation_id: randomUUID(),
      p_household: { name: "Family", members: [{ party_id: person }] },
    });

    expect("data" in reply).toBe(true);
    idOf("data" in reply ? reply.data : null, "householdId");
    await late.query("commit");
    await expect(kindOf(db, person)).resolves.toMatchObject([
      { party_kind: "person", party_kind_source: "staff" },
    ]);
  });

  it("waits for a donor lock on a legacy church before refusing a household member", async () => {
    const person = await party(db);
    await db.query(
      "alter table public.donors disable trigger donors_record_party_kind",
    );

    try {
      await db.query(
        "insert into donors(tenant_id,party_id,type) values ($1,$2,'church')",
        [A, person],
      );
    } finally {
      await db.query(
        "alter table public.donors enable trigger donors_record_party_kind",
      );
    }

    const history = `select id::text as entry from households
      union all select id::text from crm_audit_events order by entry`;

    const initial = await read(history);

    await first.query("begin");
    await first.query(
      "update donors set phone='5550101' where tenant_id=$1 and party_id=$2",
      [A, person],
    );
    await expect(
      racing("create_crm_household", {
        p_operation_id: randomUUID(),
        p_household: { name: "Family", members: [{ party_id: person }] },
      }),
    ).resolves.toEqual({ data: refused("not_a_person", person) });
    await late.query("commit");
    await expect(kindOf(db, person)).resolves.toMatchObject([
      { party_kind: null, party_kind_source: null },
    ]);
    await expect(read(history)).resolves.toEqual(initial);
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

  it.each([
    "set_crm_party_kind",
    "create_crm_household",
    "add_crm_organization_contact",
  ] as const)(
    "%s lets a settling gift lock the giver before a lower-ID worker",
    async (name) => {
      await db.query("begin");
      const { A: side } = await seedTwoTenants(db);
      const owner = await addMember(db, side.tenant);
      const giver = await giftGiver(db, side, { link: true, donor: true });
      const high = requiredFixture(giver.party);
      const low = `00000000-0000-4000-8000-${randomUUID().slice(-12)}`;
      expect(low.localeCompare(high)).toBeLessThan(0);
      await db.query(
        "insert into parties(tenant_id,id,display_name,security_level,security_level_source) values($1,$2,'Field','standard','manual')",
        [side.tenant, low],
      );

      const missionary = readRowId(
        (
          await db.query(
            "insert into missionaries(tenant_id,party_id,legal_entity_id) values($1,$2,$3) returning id",
            [side.tenant, low, side.entity],
          )
        ).rows[0],
      );

      const args = {
        set_crm_party_kind: {
          p_party_ids: `{${low},${high}}`,
          p_kind: "person",
        },
        create_crm_household: {
          p_operation_id: randomUUID(),
          p_household: {
            name: "Family",
            members: [{ party_id: low }, { party_id: high }],
          },
        },
        add_crm_organization_contact: {
          p_organization_id: high,
          p_person_id: low,
        },
      };

      if (name === "add_crm_organization_contact") {
        await db.query(
          "select private.record_party_kind($1,$2,'org','staff',null,null)",
          [side.tenant, high],
        );
      }

      const intake = await giftIntake(db, side, {
        actor: { user: giver.user, email: giver.email, confirmed: true },
        lines: [{ missionary, amount: 5000 }],
      });

      await db.query("commit");
      await first.query("begin");
      await first.query("select id from parties where id=$1 for update", [
        high,
      ]);
      await late.query("begin");
      const holder = await backendPid(first);
      const waiter = await backendPid(late);

      const answer = callAs(late, owner, name, {
        p_tenant_id: side.tenant,
        ...args[name],
      });

      await expect(blockedOrSettled(db, answer, waiter, holder)).resolves.toBe(
        true,
      );
      const { outcome } = await pay(first, intake);
      await first.query("commit");
      expect(outcome).toMatchObject({
        outcome: "applied",
        effect: "succeeded",
        status: "completed",
      });
      await expect(answer).resolves.toMatchObject({
        data: { outcome: name === "set_crm_party_kind" ? "done" : "added" },
      });
    },
  );

  it("an organization waits on the settling gift's email lock before checking the address", async () => {
    await db.query("begin");
    const { A: side } = await seedTwoTenants(db);
    const owner = await addMember(db, side.tenant);
    const email = uniqueEmail();
    const intake = await giftIntake(db, side, { contact: { email } });
    await db.query("commit");
    await first.query("begin");
    expect((await pay(first, intake)).outcome).toMatchObject({
      outcome: "applied",
      effect: "succeeded",
    });
    await late.query("begin");
    const waiter = await backendPid(late);
    const holder = await backendPid(first);

    const answer = callAs(late, owner, "create_crm_organization", {
      p_tenant_id: side.tenant,
      p_operation_id: randomUUID(),
      p_organization: { name: "Foundation", email },
    });

    await expect(blockedOrSettled(db, answer, waiter, holder)).resolves.toBe(
      true,
    );

    const waiting = await db.query(
      "select locktype from pg_locks where pid=$1 and not granted",
      [waiter],
    );

    await first.query("commit");
    await expect(answer).resolves.toEqual({ data: refused("email_taken") });
    expect(waiting.rows).toEqual([{ locktype: "advisory" }]);
  });

  const organization = async () => {
    await db.query("begin");

    const id = idOf(
      await command(db, "create_crm_organization", {
        p_operation_id: randomUUID(),
        p_organization: { name: "Charity" },
      }),
      "organizationId",
    );

    await db.query("commit");

    return id;
  };

  it("rechecks an organization archived while a profile edit waits", async () => {
    const id = await organization();
    await first.query("begin");
    await first.query(
      "update parties set lifecycle_status='archived' where id=$1",
      [id],
    );
    await expect(
      racing("update_crm_organization", {
        p_organization_id: id,
        p_values: { is_matching_gift_company: true },
      }),
    ).resolves.toEqual({ data: refused("record_closed") });
  });

  it("rechecks a person archived while adding an organization contact", async () => {
    const org = await organization();
    const person = await party(db, "person");
    await first.query("begin");
    await first.query(
      "update parties set lifecycle_status='archived' where id=$1",
      [person],
    );
    await expect(
      racing("add_crm_organization_contact", {
        p_organization_id: org,
        p_person_id: person,
      }),
    ).resolves.toEqual({ data: refused("record_closed", person) });
  });

  it("rejects a new head whose membership ended after the snapshot", async () => {
    const home = await household(db);
    const person = await party(db, "person");
    await first.query("begin");

    const membership = idOf(
      await command(first, "add_crm_household_member", join(home, person)),
      "membershipId",
    );

    await first.query("commit; begin");
    await late.query("begin isolation level repeatable read");
    await expect(
      late.query(
        "select id from household_members where id=$1 and ended_at is null",
        [membership],
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
    await expect(
      command(first, "end_crm_household_member", {
        p_membership_id: membership,
      }),
    ).resolves.toEqual({ outcome: "changed", headCleared: false });
    await first.query("commit");
    await expect(
      callAs(late, second, "update_crm_household", {
        p_tenant_id: A,
        p_household_id: home,
        p_values: { head_party_id: person },
      }),
    ).resolves.toMatchObject({ code: "25001" });
  });

  it.each(["update_crm_organization", "set_crm_party_kind"])(
    "%s waits for the imported donor before touching its binding",
    async (name) => {
      const org = name === "update_crm_organization";
      const id = org ? await organization() : await party(db);

      if (!org) {
        await db.query(
          "insert into donors(tenant_id,party_id) values ($1,$2)",
          [A, id],
        );
        await db.query("update donors set type='Church' where party_id=$1", [
          id,
        ]);
      }

      await bindImportedDonor(db, id);
      await first.query("begin");
      await first.query("select id from donors where party_id=$1 for update", [
        id,
      ]);
      await late.query("begin");
      const holder = await backendPid(first);
      const waiter = await backendPid(late);

      const args: Arguments = org
        ? { p_organization_id: id, p_values: { name: "Revised" } }
        : { p_party_ids: `{${id}}`, p_kind: "person" };

      const answer = callAs(late, second, name, { p_tenant_id: A, ...args });
      await expect(blockedOrSettled(db, answer, waiter, holder)).resolves.toBe(
        true,
      );

      try {
        await expect(
          db.query(
            "select party_id from private.import_bindings where party_id=$1 and touched_at is null for update nowait",
            [id],
          ),
        ).resolves.toMatchObject({ rowCount: 1 });
        await first.query(
          "update donors set phone='5551234567' where party_id=$1",
          [id],
        );
      } finally {
        await first.query("commit");
        await answer;
      }

      await expect(answer).resolves.toEqual({
        data: org
          ? { outcome: "changed" }
          : { outcome: "done", records: [{ partyId: id, outcome: "changed" }] },
      });
      expect(
        (await late.query("select phone from donors where party_id=$1", [id]))
          .rows,
      ).toEqual([{ phone: "5551234567" }]);
    },
  );

  it("refuses repeatable-read party classification so a concurrent donor insert cannot miss the mirror", async () => {
    const id = await party(db);

    for (const isolation of ["repeatable read", "serializable"]) {
      await late.query(`begin isolation level ${isolation}`);
      await late.query("select id from parties where id=$1", [id]);

      if (isolation === "repeatable read") {
        await first.query("begin");
        await first.query(
          "insert into donors(tenant_id,party_id) values ($1,$2)",
          [A, id],
        );
        await first.query("commit");
      }

      await expect(
        callAs(late, second, "set_crm_party_kind", {
          p_tenant_id: A,
          p_party_ids: `{${id}}`,
          p_kind: "org",
        }),
      ).resolves.toMatchObject({ code: "25001" });
      await late.query("rollback");
    }

    await expect(kindOf(db, id)).resolves.toMatchObject([
      { party_kind: null, party_kind_source: null },
    ]);
    expect(
      (await db.query("select type from donors where party_id=$1", [id])).rows,
    ).toEqual([{ type: "individual" }]);

    await late.query("begin");
    await expect(
      callAs(late, second, "set_crm_party_kind", {
        p_tenant_id: A,
        p_party_ids: `{${id}}`,
        p_kind: "org",
      }),
    ).resolves.toEqual({
      data: { outcome: "done", records: [{ partyId: id, outcome: "changed" }] },
    });
    await late.query("commit");
    expect(
      (await db.query("select type from donors where party_id=$1", [id])).rows,
    ).toEqual([{ type: "organization" }]);
  });

  it("refuses repeatable-read organization updates so a concurrent donor insert cannot miss the mirror", async () => {
    const id = await party(db, "org");
    await db.query(
      "insert into org_profiles(tenant_id,id,org_type) values ($1,$2,'foundation')",
      [A, id],
    );

    for (const isolation of ["repeatable read", "serializable"]) {
      await late.query(`begin isolation level ${isolation}`);
      await late.query("select id from parties where id=$1", [id]);

      if (isolation === "repeatable read") {
        await first.query("begin");
        await first.query(
          "insert into donors(tenant_id,party_id,name,type) values ($1,$2,'Original','foundation')",
          [A, id],
        );
        await first.query("commit");
      }

      await expect(
        callAs(late, second, "update_crm_organization", {
          p_tenant_id: A,
          p_organization_id: id,
          p_values: {
            name: "Renamed",
            org_type: "church",
            legal_name: "Renamed Church",
          },
        }),
      ).resolves.toMatchObject({ code: "25001" });
      await late.query("rollback");
    }

    expect(
      (
        await db.query(
          "select name,type,organization from donors where party_id=$1",
          [id],
        )
      ).rows,
    ).toEqual([{ name: "Original", type: "foundation", organization: null }]);

    await late.query("begin");
    await expect(
      callAs(late, second, "update_crm_organization", {
        p_tenant_id: A,
        p_organization_id: id,
        p_values: {
          name: "Renamed",
          org_type: "church",
          legal_name: "Renamed Church",
        },
      }),
    ).resolves.toEqual({ data: { outcome: "changed" } });
    await late.query("commit");
    expect(
      (
        await db.query(
          "select name,type,organization from donors where party_id=$1",
          [id],
        )
      ).rows,
    ).toEqual([
      { name: "Renamed", type: "church", organization: "Renamed Church" },
    ]);
  });
});
