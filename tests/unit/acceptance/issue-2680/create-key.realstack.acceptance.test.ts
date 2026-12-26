import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  backendPid,
  fixtureIds,
  fixtureSql,
  keepAs,
  lit,
  waitsOn,
  who,
} from "./harness";

import type { Ids, Outcome, Who } from "./harness";
import {
  readColumn,
  readRequiredRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const SIGNATURE =
  "create_ministry_update(uuid,uuid,text,text,jsonb,text,text,boolean)";

function createSql(
  tenant: string,
  key: string | null,
  title: string,
  options: { publish?: boolean; visibility?: string; media?: string } = {},
) {
  return `select public.create_ministry_update(${lit(tenant)}, ${lit(key)}::uuid, ${lit(title)}, ${lit(`${title} body`)}, ${options.media ?? "'[]'"}::jsonb, ${lit(options.visibility ?? "public")}, null, ${options.publish ?? false}) as answer`;
}

function answerOf(outcome: Outcome) {
  expect(outcome.code, outcome.message).toBeNull();

  return readColumn(outcome.rows[0], "answer");
}

function savedOf(outcome: Outcome) {
  const answer = answerOf(outcome);

  return {
    id: readRowId(answer),
    revision: readText(readColumn(answer, "revision")),
  };
}

async function countOf(db: Client, sql: string, params: unknown[]) {
  return Number(readColumn((await db.query(sql, params)).rows[0], "count"));
}

async function updateOf(db: Client, post: string) {
  return readRequiredRow(
    (
      await db.query<{
        title: string;
        content: string;
        status: string;
        revision: string;
      }>(
        "select title, content, status, to_jsonb(updated_at) #>> '{}' as revision from public.posts where id = $1",
        [post],
      )
    ).rows[0],
  );
}

describe.skipIf(!ADMIN_URL)(
  "AL-3339 ISM-06: a save sent again under one key reaches the update that key created",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id: Ids = fixtureIds();
    const writeAs = keepAs(db, id);
    const queryAs = asRole(db, id);
    const missionary = who(id, "UM", "mM", "TA");
    const sameInOther = who(id, "UM", "mMB", "TB");
    const secondMissionary = who(id, "UM2", "mM2", "TA");
    const reviewer = who(id, "UST", "mST", "TA");
    const donor = who(id, "UDA", "mDA", "TA");

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const act = (caller: Who, sql: string) =>
      writeAs("authenticated", caller, sql);

    const create = async (sql: string, caller: Who = missionary) =>
      savedOf(await act(caller, sql));

    const titled = (title: string) =>
      countOf(db, "select count(*) from public.posts where title = $1", [
        title,
      ]);

    const audits = (post: string) =>
      countOf(
        db,
        "select count(*) from public.audit_logs where resource_id = $1 and action = 'ministry_update.submit'",
        [post],
      );

    async function undone(run: () => Promise<void>) {
      await db.query("savepoint undone");
      await run();
      await db.query("rollback to savepoint undone");
    }

    it("answers the same update and writes nothing when the same words come again", async () => {
      const key = randomUUID();
      const first = await create(createSql(id.TA, key, "Lost answer"));
      const again = await create(createSql(id.TA, key, "Lost answer"));

      expect(again).toEqual(first);
      await expect(titled("Lost answer")).resolves.toBe(1);
      await expect(audits(first.id)).resolves.toBe(1);
    });

    it("answers the current revision for the same words after the update's revision moved", async () => {
      const key = randomUUID();
      const first = await create(createSql(id.TA, key, "Approved since"));
      await db.query(
        "update public.posts set updated_at = updated_at - interval '1 minute' where id = $1",
        [first.id],
      );
      const again = await create(createSql(id.TA, key, "Approved since"));

      expect(again.id).toBe(first.id);
      expect(again.revision).not.toBe(first.revision);
      expect(again.revision).toBe((await updateOf(db, first.id)).revision);
      await expect(audits(first.id)).resolves.toBe(1);
    });

    it("reads no list of media as an empty one, so that save sent again writes nothing", async () => {
      const key = randomUUID();
      const sql = createSql(id.TA, key, "No media", { media: "null" });
      const first = await create(sql);

      await expect(create(sql)).resolves.toEqual(first);
      await expect(audits(first.id)).resolves.toBe(1);
    });

    it("writes nothing and answers changed when the update changed elsewhere and the words differ", async () => {
      const key = randomUUID();
      const first = await create(createSql(id.TA, key, "Before"));
      await db.query(
        "update public.posts set title = 'Changed elsewhere', updated_at = updated_at + interval '1 minute' where id = $1",
        [first.id],
      );
      const before = await updateOf(db, first.id);

      const answer = answerOf(
        await act(missionary, createSql(id.TA, key, "Overwrite")),
      );

      expect(answer).toEqual({ id: first.id, changed: true });
      await expect(updateOf(db, first.id)).resolves.toEqual(before);
      await expect(audits(first.id)).resolves.toBe(1);
      await expect(titled("Overwrite")).resolves.toBe(0);
    });

    it("creates separate updates for separate keys, with the same words too", async () => {
      const one = await create(createSql(id.TA, randomUUID(), "Same words"));
      const two = await create(createSql(id.TA, randomUUID(), "Same words"));

      expect(two.id).not.toBe(one.id);
      await expect(titled("Same words")).resolves.toBe(2);
    });

    it("creates one new update when the first one was deleted, and that key then names the new one", async () => {
      const key = randomUUID();
      const first = await create(createSql(id.TA, key, "Deleted since"));

      const deleted = await act(
        missionary,
        `select public.delete_own_ministry_update(${lit(id.TA)}, ${lit(first.id)})`,
      );

      expect(deleted.code, deleted.message).toBeNull();

      const second = await create(createSql(id.TA, key, "Deleted since"));
      const again = await create(createSql(id.TA, key, "Deleted since"));

      expect(second.id).not.toBe(first.id);
      expect(again).toEqual(second);
      await expect(titled("Deleted since")).resolves.toBe(1);
    });

    it("keeps one key apart by author and by organization", async () => {
      const key = randomUUID();
      const mine = await create(createSql(id.TA, key, "Mine"));

      const theirs = await create(
        createSql(id.TA, key, "Theirs"),
        secondMissionary,
      );

      const elsewhere = await create(
        createSql(id.TB, key, "Mine in B"),
        sameInOther,
      );

      expect(new Set([mine.id, theirs.id, elsewhere.id]).size).toBe(3);
      expect((await updateOf(db, mine.id)).title).toBe("Mine");
    });

    it("refuses a missing key and an unknown visibility (22023), on a new key and a known one", async () => {
      const key = randomUUID();
      await create(createSql(id.TA, key, "Known"));

      for (const sql of [
        createSql(id.TA, null, "Refused"),
        createSql(id.TA, randomUUID(), "Refused", { visibility: "private" }),
        createSql(id.TA, key, "Refused", { visibility: "private" }),
      ]) {
        const refused = await act(missionary, sql);
        expect(refused.code, sql).toBe("22023");
      }

      await expect(titled("Refused")).resolves.toBe(0);
    });

    it("refuses a reviewer, a donor, an anonymous caller and another organization's id (42501)", async () => {
      const refusals = [
        await act(reviewer, createSql(id.TA, randomUUID(), "Not theirs")),
        await act(donor, createSql(id.TA, randomUUID(), "Not theirs")),
        await act(missionary, createSql(id.TB, randomUUID(), "Not theirs")),
        await queryAs("anon", {}, createSql(id.TA, randomUUID(), "Not theirs")),
        await queryAs(
          "service_role",
          {},
          createSql(id.TA, randomUUID(), "Not theirs"),
        ),
      ];

      expect(refusals.map((refusal) => refusal.code)).toEqual(
        refusals.map(() => "42501"),
      );
      await expect(titled("Not theirs")).resolves.toBe(0);
    });

    it.each([
      [
        "the assignment ended",
        "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
        "mM",
        "tenant_guard:",
      ],
      [
        "the sign-in was unlinked from the worker record",
        "delete from public.account_links where tenant_id = (select tenant_id from public.parties where id = $1) and party_id = $1",
        "pMA",
        "has no ministry in this tenant",
      ],
      [
        "a second sign-in was linked to the worker record",
        `insert into public.account_links (tenant_id, user_id, party_id, linked_via)
         select tenant_id, (select user_id from authz.memberships as staff where staff.tenant_id = party.tenant_id and staff.role = 'staff' limit 1), id, 'account_claim'
           from public.parties as party where id = $1`,
        "pMA",
        "has no ministry in this tenant",
      ],
    ] as const)(
      "refuses the same words, other words and a new key alike once %s (42501)",
      async (_name, sql, subject, words) => {
        await undone(async () => {
          const key = randomUUID();
          await create(createSql(id.TA, key, "While allowed"));
          await db.query(sql, [id[subject]]);

          for (const attempt of [
            createSql(id.TA, key, "While allowed"),
            createSql(id.TA, key, "Too late"),
            createSql(id.TA, randomUUID(), "Too late"),
          ]) {
            const refused = await act(missionary, attempt);
            expect(refused.code, attempt).toBe("42501");
            expect(refused.message, attempt).toContain(words);
          }

          await expect(titled("Too late")).resolves.toBe(0);
        });
      },
    );

    it("grants EXECUTE to signed-in callers only, and the key table to the guard alone", async () => {
      const { rows } = await db.query(
        `select n.nspname as schema, p.prosecdef as definer, o.rolname as owner,
                array_agg(coalesce(g.rolname, 'PUBLIC')::text order by g.rolname::text collate "C") as grantees
           from pg_catalog.pg_proc p
           join pg_catalog.pg_namespace n on n.oid = p.pronamespace
           join pg_catalog.pg_roles o on o.oid = p.proowner
           cross join lateral pg_catalog.aclexplode(p.proacl) a
           left join pg_catalog.pg_roles g on g.oid = a.grantee
          where p.oid in (to_regprocedure($1), to_regprocedure($2))
          group by 1, 2, 3 order by definer`,
        [`public.${SIGNATURE}`, `tenant_guard.${SIGNATURE}`],
      );

      expect(rows).toEqual([
        {
          schema: "public",
          definer: false,
          owner: "postgres",
          grantees: ["authenticated", "postgres"],
        },
        {
          schema: "tenant_guard",
          definer: true,
          owner: "tenant_guard",
          grantees: ["authenticated", "tenant_guard"],
        },
      ]);

      const table = await db.query(
        `select relrowsecurity as enabled, relforcerowsecurity as forced,
                has_table_privilege('tenant_guard', oid, 'DELETE') as deletes,
                has_table_privilege('tenant_guard', oid, 'UPDATE') as updates,
                has_column_privilege('tenant_guard', oid, 'stored_revision', 'UPDATE') as moves_revision,
                (select bool_or(has_table_privilege(role, oid, 'SELECT, INSERT, UPDATE, DELETE'))
                   from unnest(array['anon', 'authenticated', 'service_role']) role) as requests
           from pg_catalog.pg_class where oid = 'private.ministry_update_create_keys'::regclass`,
      );

      expect(table.rows).toEqual([
        {
          enabled: true,
          forced: true,
          deletes: false,
          updates: false,
          moves_revision: true,
          requests: false,
        },
      ]);
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-3339 ISM-06: saves in transactions of their own under one key",
  () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    const first = new Client({ connectionString: ADMIN_URL });
    const second = new Client({ connectionString: ADMIN_URL });

    const id = {
      tenant: randomUUID(),
      user: randomUUID(),
      assignment: randomUUID(),
      party: randomUUID(),
      ministry: randomUUID(),
    };

    const caller = {
      sub: "user",
      headers: {
        "x-asym-tenant": id.tenant,
        "x-asym-assignment": id.assignment,
      },
    };

    const save = async (client: Client, sql: string) => {
      await client.query("begin");

      return await keepAs(client, id)("authenticated", caller, sql);
    };

    const committed = async (sql: string) => {
      const outcome = await save(first, sql);
      await first.query("commit");

      return savedOf(outcome);
    };

    const updates = () =>
      countOf(admin, "select count(*) from public.posts where tenant_id = $1", [
        id.tenant,
      ]);

    beforeAll(async () => {
      await Promise.all([admin.connect(), first.connect(), second.connect()]);
      await admin.query(
        `insert into public.tenants (id, name, slug) values (${lit(id.tenant)}, 'acc2680 create key', ${lit(`acc2680-create-key-${id.tenant}`)});
         insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values (${lit(id.tenant)}, ${lit(id.tenant)}, 'K', 'US', 'usd', 'K');
         insert into auth.users (id, email, email_confirmed_at) values (${lit(id.user)}, ${lit(`acc2680-create-key-${id.user}@example.test`)}, now());
         delete from authz.memberships where user_id = ${lit(id.user)};
         insert into authz.memberships (id, user_id, tenant_id, role, is_active) values (${lit(id.assignment)}, ${lit(id.user)}, ${lit(id.tenant)}, 'missionary', true);
         insert into public.parties (id, tenant_id, display_name) values (${lit(id.party)}, ${lit(id.tenant)}, 'Keyed worker');
         insert into public.missionaries (id, tenant_id, party_id, legal_entity_id) values (${lit(id.ministry)}, ${lit(id.tenant)}, ${lit(id.party)}, ${lit(id.tenant)});
         insert into public.account_links (tenant_id, user_id, party_id, linked_via) values (${lit(id.tenant)}, ${lit(id.user)}, ${lit(id.party)}, 'account_claim');`,
      );
    });

    afterAll(async () => {
      await first.end();
      await second.end();

      for (const table of [
        "public.audit_logs",
        "public.posts",
        "public.account_links",
        "public.missionaries",
        "public.parties",
        "authz.memberships",
        "public.legal_entities",
      ]) {
        await admin.query(`delete from ${table} where tenant_id = $1`, [
          id.tenant,
        ]);
      }

      await admin.query("delete from auth.users where id = $1", [id.user]);
      await admin.query("delete from public.tenants where id = $1", [
        id.tenant,
      ]);
      await admin.end();
    });

    it("saves three times under one key with other words each time into one update, which ends with the third words", async () => {
      const key = randomUUID();
      const before = await updates();
      const one = await committed(createSql(id.tenant, key, "First words"));
      const two = await committed(createSql(id.tenant, key, "Second words"));

      const three = await committed(
        createSql(id.tenant, key, "Third words", { publish: true }),
      );

      expect([two.id, three.id]).toEqual([one.id, one.id]);
      expect(new Set([one, two, three].map((s) => s.revision)).size).toBe(3);
      await expect(updateOf(admin, one.id)).resolves.toEqual({
        title: "Third words",
        content: "Third words body",
        status: "published",
        revision: three.revision,
      });
      await expect(updates()).resolves.toBe(before + 1);
    });

    it("makes the second of two saves at one moment wait, and answers both with one update", async () => {
      const key = randomUUID();
      const before = await updates();
      const waiter = await backendPid(second);
      const holder = await backendPid(first);
      const sql = createSql(id.tenant, key, "Pressed twice");
      const one = savedOf(await save(first, sql));
      const pending = save(second, sql);
      await waitsOn(admin, waiter, holder);
      await first.query("commit");
      const two = savedOf(await pending);
      await second.query("commit");

      expect(two).toEqual(one);
      await expect(updates()).resolves.toBe(before + 1);
    });

    it("creates one new update when a delete under way takes the keyed one first", async () => {
      const key = randomUUID();
      const sql = createSql(id.tenant, key, "Deleted meanwhile");
      const one = await committed(sql);
      const before = await updates();
      const waiter = await backendPid(second);
      const holder = await backendPid(first);
      await first.query("begin");
      await first.query("delete from public.posts where id = $1", [one.id]);
      const pending = save(second, sql);
      await waitsOn(admin, waiter, holder);
      await first.query("commit");
      const two = savedOf(await pending);
      await second.query("commit");

      expect(two.id).not.toBe(one.id);
      await expect(updates()).resolves.toBe(before);
    });
  },
);
