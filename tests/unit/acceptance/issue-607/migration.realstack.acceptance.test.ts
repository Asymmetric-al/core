import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  backendPid,
  migration,
} from "../issue-2678/harness";
import { openMailReplay } from "../issue-2681/wp8b-mail-migration-replay";
import { A, party } from "../issue-570/harness";
import { blockedOrSettled } from "../shared/postgres";
import { pay } from "../issue-2681/wp8a-rest1-harness";
import {
  assignmentToRevoke,
  commit,
  contenders,
  giftToWorker,
  login,
  orderedPeople,
} from "./races";
import { actor, added, commands, importedPerson, staff } from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const up = path.basename(migration("al607_stored_relationships"));
const down = `rollback_${up}`;

const inventory = `with targets as (select oid from pg_class where relname in ('crm_relationship_types','crm_relationships') and relnamespace='public'::regnamespace)
select item from (
  select concat(relname,relacl,relrowsecurity,relforcerowsecurity) item from pg_class where oid in (select * from targets)
  union all select concat(attrelid::regclass,attname,format_type(atttypid,atttypmod),attnotnull,attacl,pg_get_expr(adbin,adrelid))
    from pg_attribute left join pg_attrdef on attrelid=adrelid and attnum=adnum where attrelid in (select * from targets) and attnum>0
  union all select concat(conname,pg_get_constraintdef(oid)) from pg_constraint where conrelid in (select * from targets)
  union all select concat(conname,oid,convalidated) from pg_constraint
    where conrelid='public.crm_audit_events'::regclass and conname='crm_audit_events_fields_check'
  union all select pg_get_indexdef(indexrelid) from pg_index where indrelid in (select * from targets)
  union all select p::text from pg_policies p where tablename in ('crm_relationship_types','crm_relationships')
  union all select pg_get_triggerdef(oid) from pg_trigger where not tgisinternal and (tgrelid in (select * from targets) or tgname like 'tenants_crm_relationship%')
  union all select concat(pg_get_functiondef(oid),proacl) from pg_proc where proname like '%crm_relationship%' or proname='crm_derived_relationship_kinds'
  union all select concat(record_type,field_key,surface,visible,editable,exportable,sensitivity_category) from field_policies where record_type like 'crm_relationship%'
) details order by item collate "C"`;

describe.skipIf(!ADMIN_URL)("AL-607 on an isolated migration replay", () => {
  let replay: Awaited<ReturnType<typeof openMailReplay>>;
  let db: Client;
  let other: Client;
  let holder: Client;
  let race: ReturnType<typeof contenders>;

  const catalog = async () =>
    (await db.query<{ item: string }>(inventory)).rows;

  async function replayCatalog() {
    replay = await openMailReplay(ADMIN_URL, up);
    db = new Client({ connectionString: replay.url });
    other = new Client({ connectionString: replay.url });
    await db.connect();
    await other.connect();
    holder = new Client({ connectionString: replay.url });
    await holder.connect();
    race = contenders(holder, db, other);
    await db.query(
      "insert into tenants(name,slug) values ('Existing','existing-607')",
    );

    const before = await catalog();
    replay.apply(up);
    const after = await catalog();

    const types = await db.query(
      "select 1 from crm_relationship_types t join tenants n on t.tenant_id=n.id where n.slug='existing-607'",
    );

    replay.apply(down);
    const removed = await catalog();
    replay.apply(up);
    const restored = await catalog();
    const seed = readFileSync("supabase/seed.sql", "utf-8");
    const counts = [];

    for (let i = 0; i < 2; i++) {
      await db.query(seed);

      const { rows } = await db.query<{ types: number; edges: number }>(
        "select (select count(*)::int from crm_relationship_types) types, count(*)::int edges from crm_relationships",
      );

      counts.push(rows[0]);
    }

    return { before, after, removed, restored, types: types.rowCount, counts };
  }

  let replayed: Awaited<ReturnType<typeof replayCatalog>>;

  beforeAll(async () => {
    replayed = await replayCatalog();
  }, 150_000);

  afterAll(async () => {
    await holder?.end();
    await other?.end();
    await db?.end();
    await replay?.close();
  });

  it("backfills existing organizations, restores the same catalog after rollback and reseeds twice", () => {
    expect(replayed.types).toBe(7);
    expect(replayed.after).not.toEqual(replayed.before);
    expect(replayed.removed).toEqual(replayed.before);
    expect(replayed.restored).toEqual(replayed.after);
    expect(replayed.counts).toEqual([
      { types: 14, edges: 11 },
      { types: 14, edges: 11 },
    ]);
  });

  it("refuses rollback when stored history exists", async () => {
    const sql = readFileSync(`supabase/migrations/${down}`, "utf-8");

    try {
      await expect(db.query(sql)).rejects.toMatchObject({ code: "55000" });
    } finally {
      await db.query("rollback");
    }

    expect(
      (
        await db.query(
          "select 1 from crm_relationships where ended_at is not null",
        )
      ).rows,
    ).toHaveLength(1);
  });

  it.each([
    [
      "relabeled",
      "update crm_relationship_types set forward_label='Custom' where tenant_id=$1 and key='family'",
    ],
    [
      "added",
      `insert into crm_relationship_types(tenant_id,key,forward_label,inverse_label,from_party_kinds,to_party_kinds,is_system)
       values ($1,'mentor','Mentors','Mentored by','{person}','{person}',false)`,
    ],
    [
      "deleted",
      "delete from crm_relationship_types where tenant_id=$1 and key='family'",
    ],
    [
      "no longer marked as system",
      "update crm_relationship_types set is_system=false where tenant_id=$1 and key='family'",
    ],
  ])(
    "refuses rollback when a type is %s in just one organization and there are no edges",
    async (_, customize) => {
      const sql = readFileSync(`supabase/migrations/${down}`, "utf-8");

      await db.query("begin");

      try {
        await db.query("delete from crm_relationships");
        expect((await db.query(customize, [A])).rowCount).toBe(1);
        expect(
          (await db.query("select 1 from crm_relationships")).rows,
        ).toEqual([]);
        await expect(db.query(sql)).rejects.toMatchObject({ code: "55000" });
      } finally {
        await db.query("rollback");
      }
    },
  );

  async function contended<T, U>(
    first: () => Promise<T>,
    second: () => Promise<U>,
  ) {
    const holderPid = await backendPid(db);
    const waiter = await backendPid(other);
    await db.query("begin");
    await other.query("begin");

    try {
      const winner = await first();
      const pending = second();
      const blocked = await blockedOrSettled(db, pending, waiter, holderPid);
      await db.query("commit");
      const follower = await pending;
      expect(blocked).toBe(true);

      return [winner, follower] as const;
    } finally {
      await db.query("rollback");
      await other.query("rollback");
    }
  }

  it("serializes simultaneous copies and competing primaries on separate connections", async () => {
    const a = await party(db, "person");
    const b = await party(db, "person");
    await expect(
      contended(
        () => commands(db).add("family", a, b, "child"),
        () => commands(other).add("family", a, b, "child"),
      ),
    ).resolves.toMatchObject([
      { outcome: "added" },
      { outcome: "already_related" },
    ]);
    await expect(
      contended(
        () => commands(db).add("staff_assignment", staff, a, "donor_rep", true),
        () =>
          commands(other).add(
            "staff_assignment",
            staff,
            a,
            "regional_rep",
            true,
          ),
      ),
    ).resolves.toMatchObject([
      { outcome: "added" },
      { outcome: "other_primary" },
    ]);
  });

  it.each(["end", "change"])(
    "serializes a role change and an end with %s first",
    async (first) => {
      const a = await party(db, "person");

      const made = await contended(
        () => commands(db).add("family", staff, a, "child"),
        () => commands(other).add("family", a, staff, "parent"),
      );

      const { relationshipId: id } = added.parse(made[0]);

      const result = await contended(
        () =>
          first === "end"
            ? commands(db).end(id)
            : commands(db).change(id, "sibling"),
        () =>
          first === "end"
            ? commands(other).change(id, "sibling")
            : commands(other).end(id),
      );

      expect(result).toMatchObject(
        first === "end"
          ? [{ outcome: "ended" }, { outcome: "already_ended" }]
          : [{ outcome: "changed" }, { outcome: "ended" }],
      );
    },
  );

  it.each([
    "merged_into_party_id=$2",
    "lifecycle_status='archived'",
    "import_archived_at=now()",
  ])("waits for %s before validating either endpoint", async (set) => {
    const writer = db;
    const reader = commands(other);

    for (const left of [true, false]) {
      const a = await party(db, "person");
      const b = await party(db, "person");
      const values = set.includes("$2") ? [a, staff] : [a];

      const result = await contended(
        () =>
          writer.query(
            `update parties set ${set} where id=$1 and tenant_id='${A}'`,
            values,
          ),
        () => reader.add("family", left ? a : b, left ? b : a, "sibling"),
      );

      expect(result[1]).toEqual({ outcome: "party_not_present" });
    }
  });

  describe("lock races", () => {
    const pauseOnParty = (id: string) =>
      holder.query("select 1 from parties where id=$1 for update", [id]);

    async function pauseMembershipAndInsert() {
      await holder.query(
        "select 1 from authz.memberships where user_id=$1 and tenant_id=$2 and role='staff' for update",
        [actor, A],
      );
      await holder.query("lock table public.crm_relationships in share mode");
    }

    it("requires a retry if a merge moves the link while a role change waits", async () => {
      const loser = await party(db, "person");
      const survivor = await party(db, "person");

      const { relationshipId: id } = added.parse(
        await commit(db, () =>
          commands(db).add("family", staff, loser, "child"),
        ),
      );

      await expect(
        race(
          () => pauseOnParty(loser),
          async () => {
            await db.query("select tenant_guard.lock_crm_parties($1,$2)", [
              A,
              [loser, survivor],
            ]);
            await db.query(
              "update parties set merged_into_party_id=$2 where id=$1",
              [loser, survivor],
            );

            return await db.query(
              "update crm_relationships set to_party_id=$2 where id=$1",
              [id, survivor],
            );
          },
          () => commands(other).change(id, "sibling"),
        ),
      ).resolves.toMatchObject([
        { rowCount: 1 },
        { outcome: "unknown_relationship" },
      ]);
      await expect(
        commit(other, () => commands(other).change(id, "sibling")),
      ).resolves.toEqual({ outcome: "changed", relationshipId: id });
    });

    it("starts a replacement without a supplied date only after the old link ends", async () => {
      const { low, high } = await orderedPeople(db);

      const { relationshipId: id } = added.parse(
        await commit(db, () => commands(db).add("family", low, high, "child")),
      );

      const [ended, replacement] = await race(
        () => pauseOnParty(low),
        () => commands(db).end(id),
        () => commands(other).add("family", low, high, "child", false, null),
      );

      expect(ended).toEqual({ outcome: "ended", relationshipId: id });
      const next = added.parse(replacement);

      const dates = await db.query(
        `select b.started_at >= a.ended_at as ordered from crm_relationships a
         join crm_relationships b on b.tenant_id=a.tenant_id where a.id=$1 and b.id=$2`,
        [id, next.relationshipId],
      );

      expect(dates.rows).toEqual([{ ordered: true }]);
    });

    it("adds opposite relationships on the first use of two imported people", async () => {
      const { person: a } = await importedPerson(db);
      const { person: b } = await importedPerson(db);
      await expect(
        race(
          () =>
            holder.query(
              "select 1 from private.import_bindings where tenant_id=$1 and party_id=$2 for update",
              [A, a],
            ),
          () => commands(db).add("family", a, b, "sibling"),
          () => commands(other).add("reports_to", b, a, "field_leader"),
        ),
      ).resolves.toMatchObject([{ outcome: "added" }, { outcome: "added" }]);
    });

    it("refuses crossing staff role changes without ending either assignment", async () => {
      const target = await party(db, "org");

      const assign = (role: string) =>
        commit(db, () =>
          commands(db).add("staff_assignment", staff, target, role),
        );

      const a = added.parse(await assign("donor_rep"));
      const b = added.parse(await assign("mobilizer"));
      await expect(
        race(
          () => holder.query("lock table crm_audit_events in share mode"),
          () => commands(db).change(a.relationshipId, "mobilizer"),
          () => commands(other).change(b.relationshipId, "donor_rep"),
        ),
      ).resolves.toEqual([
        { outcome: "already_related" },
        { outcome: "already_related" },
      ]);
      expect(
        (
          await db.query(
            "select 1 from crm_relationships where to_party_id=$1 and ended_at is null",
            [target],
          )
        ).rowCount,
      ).toBe(2);
    });

    it("assigns while redeem_account_claim checks the same donor", async () => {
      const { person, donor, email } = await importedPerson(db);
      const token = randomUUID();
      await db.query(
        `insert into account_claim_requests
        (tenant_id,donor_id,email,requested_by,token_sha256,token_expires_at,donor_email_at_issue,donor_email_revision_at_issue)
        values ($1,$2,$3,$4,sha256(convert_to($5,'UTF8')),now()+interval '1 hour',$3,1)`,
        [A, donor, email, actor, token],
      );
      await expect(
        race(
          pauseMembershipAndInsert,
          async () => {
            await login(db);

            return (
              await db.query<{ result: unknown }>(
                "select tenant_guard.redeem_account_claim($1,$2) result",
                [A, token],
              )
            ).rows;
          },
          () =>
            commands(other).add("staff_assignment", staff, person, "donor_rep"),
        ),
      ).resolves.toMatchObject([
        [{ result: { status: "refused" } }],
        { outcome: "added" },
      ]);
    });

    it("assigns while the same staff member accepts a worker invitation", async () => {
      const target = await party(db, "org");
      const selector = randomUUID().replaceAll("-", "");
      const verifier = randomUUID();
      await db.query(
        "update auth.users set email_confirmed_at=coalesce(email_confirmed_at,now()) where id=$1",
        [actor],
      );
      await db.query(
        `insert into membership_invitations
        (tenant_id,email,role,purpose,delivery_mode,selector,verifier_digest,reason,expires_at,party_id)
        select $1,email,'missionary','member_invite','email',$2,sha256(convert_to('asym-membership-invitation:v1:'||$2||':'||$3,'UTF8')),
        'Invite worker',now()+interval '1 day',$4 from auth.users where id=$5`,
        [A, selector, verifier, staff, actor],
      );
      await expect(
        race(
          pauseMembershipAndInsert,
          async () => {
            await login(db);

            return (
              await db.query<{ result: unknown }>(
                "select tenant_guard.accept_membership_invitation($1,$2) result",
                [selector, verifier],
              )
            ).rows;
          },
          () =>
            commands(other).add("staff_assignment", staff, target, "donor_rep"),
        ),
      ).resolves.toMatchObject([
        [{ result: { party_id: staff, role: "missionary" } }],
        { outcome: "added" },
      ]);
    });

    it("locks the caller's assignment first while revoke_membership revokes the colleague", async () => {
      const { caller, assignee, target, low, high } =
        await assignmentToRevoke(db);

      await expect(
        race(
          () => pauseOnParty(target),
          async () => {
            await db.query(
              "select 1 from authz.memberships where tenant_id=$1 and id=$2 for share",
              [A, high],
            );

            return await commands(db, A, caller).add(
              "staff_assignment",
              assignee,
              target,
              "donor_rep",
            );
          },
          async () => {
            await login(other);

            return (
              await other.query<{ result: unknown }>(
                "select tenant_guard.revoke_membership($1,$2,'Left') result",
                [A, low],
              )
            ).rows;
          },
        ),
      ).resolves.toMatchObject([
        { outcome: "added" },
        [{ result: { changed: true, membership_id: low } }],
      ]);
    });

    it("locks two non-workers in ascending order alongside another party writer", async () => {
      const { low, high } = await orderedPeople(db);
      await expect(
        race(
          () => pauseOnParty(high),
          () => commands(db).add("family", high, low, "sibling"),
          () =>
            other.query(
              "select id from parties where tenant_id=$1 and id in ($2,$3) order by id for no key update",
              [A, low, high],
            ),
        ),
      ).resolves.toMatchObject([{ outcome: "added" }, { rowCount: 2 }]);
    });

    it("locks the giver before a lower-ID worker while their gift settles", async () => {
      const { tenant, worker, giver, intake } = await commit(db, () =>
        giftToWorker(db),
      );

      await expect(
        race(
          () => pauseOnParty(giver),
          () => pay(db, intake),
          () => commands(other, tenant).add("family", worker, giver, "sibling"),
        ),
      ).resolves.toMatchObject([
        { outcome: { outcome: "applied" } },
        { outcome: "added" },
      ]);
      expect(
        (
          await db.query(
            `select d.party_id from donations g join donors d on (d.tenant_id,d.id)=(g.tenant_id,g.donor_id) where g.id=$1`,
            [intake.donationId],
          )
        ).rows,
      ).toEqual([{ party_id: giver }]);
    });
  });
});
