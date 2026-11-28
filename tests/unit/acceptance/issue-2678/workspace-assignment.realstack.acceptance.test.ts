import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, backendPid, waitsOn } from "./harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

/**
 * AL-2678, WP5 rest part C: the missionary workspace by assignment, on the
 * migrated database. One committed fixture of two organizations, removed in
 * afterAll; every read and write runs as service_role (the entries' only
 * grantee) inside a transaction that is rolled back, except the two-session
 * cases, which commit nothing of their own.
 *
 * X works in A and in B. Y works in A and Y's worker row has X's login as its
 * id: the profile id and the worker id that collide today. The unplaced
 * memberships are the inventory's states 1 to 6, a staff membership and a
 * revoked one.
 */
const KEYS = [
  "TA",
  "TB",
  ...["X", "Y", "U1", "U2", "U4", "U5", "U5b", "Z", "U6", "S", "R"],
  ...["mXA", "mXB", "mYA", "mU1", "mU2", "mU4", "mU5", "mU5b", "mZ", "mU6"],
  ...["mS", "mR"],
  ...["pXA", "pXB", "pY", "pU2", "pU4", "pU5", "pZ", "pU6", "pU6b", "pS"],
  "pR",
  ...["wXA", "wXB", "wU2", "wU5", "wZ", "wU6", "wU6b", "wS", "wR"],
  ...["pdXA", "pdXB", "pdY", "dXA", "dXB", "dY"],
  ...["tXA", "tXB", "tY", "tNull", "tCross"],
  ...["frXA", "frXB", "frY", "aXA", "aXB", "aY"],
] as const;
type Key = (typeof KEYS)[number];
const LOGINS = [
  "X",
  "Y",
  "U1",
  "U2",
  "U4",
  "U5",
  "U5b",
  "Z",
  "U6",
  "S",
  "R",
] as const;

const NOT_SET_UP = { code: "55000", hint: "worker_record_not_set_up" };
const CHANGED = { code: "40001", hint: "worker_record_changed" };

const GRANTS = `
  grant select, insert, update, delete on public.missionary_tasks, public.donor_activities, public.follower_requests to service_role;
  grant select, update on public.missionaries to service_role;
  grant select on public.donors, public.account_links, public.parties to service_role`;

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 rest part C: the workspace by assignment, on the migrated database (the resolver's five conditions; the entries' refusal, scope, key check and grants)",
  () => {
    const id = Object.fromEntries(KEYS.map((k) => [k, randomUUID()])) as Record<
      Key,
      string
    >;
    // Y's worker row takes X's login as its id: the collision.
    const wY = () => id.X;
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    const s1 = new pg.Client({ connectionString: ADMIN_URL });
    const s2 = new pg.Client({ connectionString: ADMIN_URL });

    type Failure = { code: string; hint: string | null; message: string };

    /** One statement as service_role in a rolled-back transaction. */
    async function asService<T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
      then?: (client: pg.Client) => Promise<void>,
    ): Promise<{ rows: T[] } | Failure> {
      await admin.query("begin");
      try {
        await admin.query(GRANTS);
        await admin.query("set local role service_role");
        try {
          const result = await admin.query(sql, params);
          await admin.query("reset role");
          if (then) await then(admin);
          return { rows: result.rows as T[] };
        } catch (error) {
          const e = error as { code?: string; hint?: string; message?: string };
          return {
            code: e.code ?? "?",
            hint: e.hint ?? null,
            message: e.message ?? String(error),
          };
        }
      } finally {
        await admin.query("rollback");
      }
    }

    const rowsOf = <T>(outcome: { rows: T[] } | Failure) => {
      if (!("rows" in outcome))
        throw new Error(`refused: ${outcome.code} ${outcome.message}`);
      return outcome.rows;
    };
    const ids = (outcome: { rows: { id: string }[] } | Failure) =>
      rowsOf(outcome)
        .map((row) => row.id)
        .sort();

    beforeAll(async () => {
      await Promise.all([admin.connect(), s1.connect(), s2.connect()]);
      const q = (k: Key) => `'${id[k]}'::uuid`;
      const users = LOGINS.map(q).join(", ");
      await admin.query("begin");
      try {
        await admin.query(`
          insert into public.tenants (id, name, slug) values
            (${q("TA")}, 'wp5c A', 'wp5c-' || ${q("TA")}), (${q("TB")}, 'wp5c B', 'wp5c-' || ${q("TB")});
          insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values
            (${q("TA")}, ${q("TA")}, 'A', 'US', 'usd', 'A'), (${q("TB")}, ${q("TB")}, 'B', 'US', 'usd', 'B');
          insert into auth.users (id, email, email_confirmed_at)
            select u, 'wp5c-' || u || '@example.test', now() from unnest(array[${users}]) u;
          delete from authz.memberships where user_id = any(array[${users}]);
          insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active, revoked_at) values
            (${q("mXA")}, ${q("X")}, ${q("TA")}, 'missionary', null, true, null),
            (${q("mXB")}, ${q("X")}, ${q("TB")}, 'missionary', null, true, null),
            (${q("mYA")}, ${q("Y")}, ${q("TA")}, 'missionary', null, true, null),
            (${q("mU1")}, ${q("U1")}, ${q("TA")}, 'missionary', null, true, null),
            (${q("mU2")}, ${q("U2")}, ${q("TA")}, 'missionary', null, true, null),
            (${q("mU4")}, ${q("U4")}, ${q("TA")}, 'missionary', null, true, null),
            (${q("mU5")}, ${q("U5")}, ${q("TA")}, 'missionary', null, true, null),
            (${q("mU5b")}, ${q("U5b")}, ${q("TA")}, 'missionary', null, true, null),
            (${q("mZ")}, ${q("Z")}, ${q("TA")}, 'missionary', null, true, null),
            (${q("mU6")}, ${q("U6")}, ${q("TA")}, 'missionary', null, true, null),
            (${q("mS")}, ${q("S")}, ${q("TA")}, 'staff', 'development', true, null),
            (${q("mR")}, ${q("R")}, ${q("TA")}, 'missionary', null, false, now());
          insert into public.parties (id, tenant_id, display_name) values
            (${q("pXA")}, ${q("TA")}, 'X in A'), (${q("pXB")}, ${q("TB")}, 'X in B'),
            (${q("pY")}, ${q("TA")}, 'Y'), (${q("pU2")}, ${q("TA")}, 'U2'),
            (${q("pU4")}, ${q("TA")}, 'U4 donor side'), (${q("pU5")}, ${q("TA")}, 'U5'),
            (${q("pZ")}, ${q("TA")}, 'Z'), (${q("pU6")}, ${q("TA")}, 'U6'),
            (${q("pU6b")}, ${q("TA")}, 'U6 second'), (${q("pS")}, ${q("TA")}, 'S'),
            (${q("pR")}, ${q("TA")}, 'R'),
            (${q("pdXA")}, ${q("TA")}, 'Partner of X in A'), (${q("pdXB")}, ${q("TB")}, 'Partner of X in B'),
            (${q("pdY")}, ${q("TA")}, 'Partner of Y');
          insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id) values
            (${q("wXA")}, ${q("TA")}, ${q("pXA")}, ${q("X")}, ${q("TA")}),
            (${q("wXB")}, ${q("TB")}, ${q("pXB")}, ${q("X")}, ${q("TB")}),
            (${q("X")}, ${q("TA")}, ${q("pY")}, ${q("Y")}, ${q("TA")}),
            (${q("wU2")}, ${q("TA")}, ${q("pU2")}, ${q("U2")}, ${q("TA")}),
            (${q("wU5")}, ${q("TA")}, ${q("pU5")}, null, ${q("TA")}),
            (${q("wZ")}, ${q("TA")}, ${q("pZ")}, ${q("Z")}, ${q("TA")}),
            (${q("wU6")}, ${q("TA")}, ${q("pU6")}, ${q("U6")}, ${q("TA")}),
            (${q("wU6b")}, ${q("TA")}, ${q("pU6b")}, ${q("U6")}, ${q("TA")}),
            (${q("wS")}, ${q("TA")}, ${q("pS")}, ${q("S")}, ${q("TA")}),
            (${q("wR")}, ${q("TA")}, ${q("pR")}, ${q("R")}, ${q("TA")});
          insert into public.account_links (tenant_id, user_id, party_id, linked_via) values
            (${q("TA")}, ${q("X")}, ${q("pXA")}, 'invitation'),
            (${q("TB")}, ${q("X")}, ${q("pXB")}, 'invitation'),
            (${q("TA")}, ${q("Y")}, ${q("pY")}, 'invitation'),
            (${q("TA")}, ${q("U4")}, ${q("pU4")}, 'account_claim'),
            (${q("TA")}, ${q("U5")}, ${q("pU5")}, 'invitation'),
            (${q("TA")}, ${q("U5b")}, ${q("pZ")}, 'account_claim'),
            (${q("TA")}, ${q("Z")}, ${q("pZ")}, 'invitation'),
            (${q("TA")}, ${q("U6")}, ${q("pU6")}, 'invitation'),
            (${q("TA")}, ${q("S")}, ${q("pS")}, 'invitation'),
            (${q("TA")}, ${q("R")}, ${q("pR")}, 'invitation');
          insert into public.donors (id, tenant_id, party_id, missionary_id, name) values
            (${q("dXA")}, ${q("TA")}, ${q("pdXA")}, ${q("X")}, 'Partner of X in A'),
            (${q("dXB")}, ${q("TB")}, ${q("pdXB")}, ${q("X")}, 'Partner of X in B'),
            (${q("dY")}, ${q("TA")}, ${q("pdY")}, ${q("Y")}, 'Partner of Y');
          insert into public.missionary_tasks (id, tenant_id, missionary_id, donor_id, title) values
            (${q("tXA")}, ${q("TA")}, ${q("X")}, ${q("dXA")}, 'X in A'),
            (${q("tXB")}, ${q("TB")}, ${q("X")}, ${q("dXB")}, 'X in B'),
            (${q("tY")}, ${q("TA")}, ${q("Y")}, ${q("dY")}, 'Y'),
            (${q("tCross")}, ${q("TA")}, ${q("X")}, ${q("dY")}, 'X naming Y''s partner');
          insert into public.follower_requests (id, tenant_id, missionary_id, donor_id, status) values
            (${q("frXA")}, ${q("TA")}, ${q("X")}, ${q("dXA")}, 'pending'),
            (${q("frXB")}, ${q("TB")}, ${q("X")}, ${q("dXB")}, 'pending'),
            (${q("frY")}, ${q("TA")}, ${q("Y")}, ${q("dY")}, 'pending');
          insert into public.donor_activities (id, tenant_id, donor_id, type, title) values
            (${q("aXA")}, ${q("TA")}, ${q("dXA")}, 'note', 'X in A'),
            (${q("aXB")}, ${q("TB")}, ${q("dXB")}, 'note', 'X in B'),
            (${q("aY")}, ${q("TA")}, ${q("dY")}, 'note', 'Y');`);
        // A row a live writer left with no key (R24): the key trigger is
        // bypassed for this one insert, as a writer that predates it would.
        await admin.query("set local session_replication_role = replica");
        await admin.query(
          "insert into public.missionary_tasks (id, tenant_id, missionary_id, title, ministry_assignment_id) values ($1, $2, $3, 'No key', null)",
          [id.tNull, id.TA, id.X],
        );
        await admin.query("set local session_replication_role = origin");
        await admin.query("commit");
      } catch (error) {
        await admin.query("rollback");
        throw error;
      }
      const keys = await admin.query(
        "select id, ministry_assignment_id as key from public.missionary_tasks where id = any($1::uuid[])",
        [[id.tXA, id.tXB, id.tY, id.tCross, id.tNull]],
      );
      const keyOf = Object.fromEntries(
        keys.rows.map((row) => [row.id, row.key]),
      );
      // The fixture is what the cases below assume.
      expect(keyOf).toEqual({
        [id.tXA]: id.wXA,
        [id.tXB]: id.wXB,
        [id.tY]: wY(),
        [id.tCross]: id.wXA,
        [id.tNull]: null,
      });
    });

    afterAll(async () => {
      try {
        await admin.query("begin");
        for (const table of [
          "donor_activities",
          "follower_requests",
          "missionary_tasks",
          "donors",
          "account_links",
          "missionaries",
          "parties",
          "legal_entities",
        ])
          await admin.query(
            `delete from public.${table} where tenant_id = any($1::uuid[])`,
            [[id.TA, id.TB]],
          );
        await admin.query(
          "delete from authz.memberships where tenant_id = any($1::uuid[]) or user_id = any($2::uuid[])",
          [[id.TA, id.TB], LOGINS.map((k) => id[k])],
        );
        await admin.query(
          "delete from public.tenants where id = any($1::uuid[])",
          [[id.TA, id.TB]],
        );
        await admin.query("delete from auth.users where id = any($1::uuid[])", [
          LOGINS.map((k) => id[k]),
        ]);
        await admin.query("commit");
      } catch (error) {
        await admin.query("rollback");
        throw error;
      } finally {
        await Promise.all([admin.end(), s1.end(), s2.end()]);
      }
    });

    it("the resolver places a caller only on all five conditions: X in A and in B, Y whose worker id is X's login, Z; never a membership asked in another organization, states 1 to 6, a staff membership or a revoked one (rulings 4; red: the resolver does not exist)", async () => {
      const cases: [Key, Key, string | null][] = [
        ["TA", "mXA", id.wXA],
        ["TB", "mXB", id.wXB],
        ["TA", "mYA", wY()],
        ["TA", "mZ", id.wZ],
        ["TB", "mXA", null],
        ["TA", "mXB", null],
        ["TA", "mU1", null],
        ["TA", "mU2", null],
        ["TA", "mU4", null],
        ["TA", "mU5", null],
        ["TA", "mU5b", null],
        ["TA", "mU6", null],
        ["TA", "mS", null],
        ["TA", "mR", null],
      ];
      const got = rowsOf(
        await asService<{ i: number; worker: string | null }>(
          `select c.i, authz.workspace_assignment(c.tenant, c.membership) as worker
             from unnest($1::uuid[], $2::uuid[]) with ordinality as c(tenant, membership, i)
            order by c.i`,
          [cases.map((c) => id[c[0]]), cases.map((c) => id[c[1]])],
        ),
      );
      expect(got.map((row) => row.worker)).toEqual(cases.map((c) => c[2]));
    });

    it.each(["mU1", "mU5b", "mU6", "mS", "mR"] as const)(
      "every entry refuses %s, a membership the resolver cannot place, with 55000 worker_record_not_set_up, reads and writes alike, and writes nothing (ruling 3; red: the entries do not exist)",
      async (membership) => {
        const calls: [string, unknown[]][] = [
          ["select * from public.missionary_workspace_record($1, $2)", []],
          [
            "select * from public.missionary_workspace_record_write($1, $2, $3)",
            [{ bio: "dark" }],
          ],
          ["select * from public.missionary_workspace_tasks($1, $2)", []],
          [
            "select * from public.missionary_workspace_task_write($1, $2, 'create', null, $3)",
            [{ title: "dark" }],
          ],
          [
            "select * from public.missionary_workspace_activities($1, $2, $3)",
            [[id.dXA, id.dY]],
          ],
          [
            "select * from public.missionary_workspace_activity_create($1, $2, $3, 'note', 'dark', 'dark', now())",
            [id.dXA],
          ],
          [
            "select * from public.missionary_workspace_follower_requests($1, $2)",
            [],
          ],
          [
            "select * from public.missionary_workspace_follower_request_write($1, $2, 'update', $3, 'approved', null)",
            [id.frXA],
          ],
        ];
        for (const [sql, rest] of calls) {
          const outcome = await asService(sql, [
            id.TA,
            id[membership],
            ...rest,
          ]);
          expect(
            "rows" in outcome
              ? "answered"
              : { code: outcome.code, hint: outcome.hint },
            sql,
          ).toEqual(NOT_SET_UP);
        }
        const dark = await admin.query(
          "select (select count(*) from public.missionary_tasks where title = 'dark')::int + (select count(*) from public.donor_activities where title = 'dark')::int as n",
        );
        expect(dark.rows[0].n).toBe(0);
      },
    );

    it("reads scope by organization and key: X sees only A's rows in A and B's in B, Y (worker id = X's login) only Y's; the row with no key is not shown; a task names its donor only when the donor carries the task's key (invariant 2, ruling 3, never-1)", async () => {
      const tasks = (tenant: Key, membership: Key) =>
        asService<{ id: string; donor_id: string | null }>(
          "select id, donor_id from public.missionary_workspace_tasks($1, $2)",
          [id[tenant], id[membership]],
        );
      expect(ids(await tasks("TA", "mXA"))).toEqual([id.tXA, id.tCross].sort());
      expect(ids(await tasks("TB", "mXB"))).toEqual([id.tXB]);
      expect(ids(await tasks("TA", "mYA"))).toEqual([id.tY]);
      const donorOf = Object.fromEntries(
        rowsOf(await tasks("TA", "mXA")).map((row) => [row.id, row.donor_id]),
      );
      expect(donorOf).toEqual({ [id.tXA]: id.dXA, [id.tCross]: null });

      const requests = (tenant: Key, membership: Key) =>
        asService<{ id: string; donor_name: string }>(
          "select id, donor_name from public.missionary_workspace_follower_requests($1, $2)",
          [id[tenant], id[membership]],
        );
      expect(rowsOf(await requests("TA", "mXA"))).toEqual([
        { id: id.frXA, donor_name: "Partner of X in A" },
      ]);
      expect(ids(await requests("TB", "mXB"))).toEqual([id.frXB]);
      expect(ids(await requests("TA", "mYA"))).toEqual([id.frY]);

      const activities = (tenant: Key, membership: Key) =>
        asService<{ id: string }>(
          "select id from public.missionary_workspace_activities($1, $2, $3)",
          [id[tenant], id[membership], [id.dXA, id.dXB, id.dY]],
        );
      expect(ids(await activities("TA", "mXA"))).toEqual([id.aXA]);
      expect(ids(await activities("TB", "mXB"))).toEqual([id.aXB]);
      expect(ids(await activities("TA", "mYA"))).toEqual([id.aY]);

      const record = (tenant: Key, membership: Key) =>
        asService<{ id: string }>(
          "select id from public.missionary_workspace_record($1, $2)",
          [id[tenant], id[membership]],
        );
      expect(ids(await record("TA", "mXA"))).toEqual([id.wXA]);
      expect(ids(await record("TB", "mXB"))).toEqual([id.wXB]);
      expect(ids(await record("TA", "mYA"))).toEqual([wY()]);
    });

    it("the released handlers answer as before: missionary_owned_tasks still lists by profile, the row with no key included (working rule 1, guard)", async () => {
      expect(
        ids(
          await asService<{ id: string }>(
            "select id from public.missionary_owned_tasks($1, $2, $3)",
            [id.X, id.TA, id.mXA],
          ),
        ),
      ).toEqual([id.tXA, id.tCross, id.tNull].sort());
    });

    it("writes: a task X creates in B names X's login and carries X's key in B; Y cannot edit, delete or decide X's rows, nor log on X's partner; a key in a patch is ignored; the record write changes only the caller's worker (invariant 2, never-1)", async () => {
      const created = rowsOf(
        await asService<{
          missionary_id: string;
          ministry_assignment_id: string;
          tenant_id: string;
        }>(
          "select missionary_id, ministry_assignment_id, tenant_id from public.missionary_workspace_task_write($1, $2, 'create', null, $3)",
          [
            id.TB,
            id.mXB,
            {
              title: "Call back",
              donor_id: id.dXB,
              ministry_assignment_id: "not-a-uuid",
            },
          ],
        ),
      );
      expect(created).toEqual([
        {
          missionary_id: id.X,
          ministry_assignment_id: id.wXB,
          tenant_id: id.TB,
        },
      ]);

      // A partner of another worker cannot be named on a new task.
      expect(
        rowsOf(
          await asService(
            "select id from public.missionary_workspace_task_write($1, $2, 'create', null, $3)",
            [id.TA, id.mYA, { title: "Theirs", donor_id: id.dXA }],
          ),
        ),
      ).toEqual([]);

      for (const [sql, params] of [
        [
          "select id from public.missionary_workspace_task_write($1, $2, 'update', $3, $4)",
          [id.TA, id.mYA, id.tXA, { title: "Taken" }],
        ],
        [
          "select id from public.missionary_workspace_task_write($1, $2, 'delete', $3, '{}')",
          [id.TA, id.mYA, id.tXA],
        ],
        [
          "select id from public.missionary_workspace_activity_create($1, $2, $3, 'note', 'Taken', 'Taken', now())",
          [id.TA, id.mYA, id.dXA],
        ],
        [
          "select id from public.missionary_workspace_follower_request_write($1, $2, 'update', $3, 'approved', null)",
          [id.TA, id.mYA, id.frXA],
        ],
        [
          "select id from public.missionary_workspace_follower_request_write($1, $2, 'delete', $3, null, null)",
          [id.TA, id.mYA, id.frXA],
        ],
        // X's membership in A asked for B's rows.
        [
          "select id from public.missionary_workspace_task_write($1, $2, 'update', $3, $4)",
          [id.TA, id.mXA, id.tXB, { title: "Taken" }],
        ],
      ] as [string, unknown[]][])
        expect(rowsOf(await asService(sql, params)), sql).toEqual([]);

      const edited = rowsOf(
        await asService<{ title: string; ministry_assignment_id: string }>(
          "select title, ministry_assignment_id from public.missionary_workspace_task_write($1, $2, 'update', $3, $4)",
          [
            id.TA,
            id.mXA,
            id.tXA,
            { title: "Edited", ministry_assignment_id: "not-a-uuid" },
          ],
        ),
      );
      expect(edited).toEqual([
        { title: "Edited", ministry_assignment_id: id.wXA },
      ]);

      const decided = rowsOf(
        await asService<{ id: string; status: string; donor_name: string }>(
          "select id, status, donor_name from public.missionary_workspace_follower_request_write($1, $2, 'update', $3, 'approved', 'comment')",
          [id.TA, id.mXA, id.frXA],
        ),
      );
      expect(decided).toEqual([
        { id: id.frXA, status: "approved", donor_name: "Partner of X in A" },
      ]);

      const logged = rowsOf(
        await asService<{ donor_id: string; tenant_id: string }>(
          "select donor_id, tenant_id from public.missionary_workspace_activity_create($1, $2, $3, 'call', 'Phone Call', 'Spoke', now())",
          [id.TA, id.mXA, id.dXA],
        ),
      );
      expect(logged).toEqual([{ donor_id: id.dXA, tenant_id: id.TA }]);

      const written = await asService<{ id: string }>(
        "select id from public.missionary_workspace_record_write($1, $2, $3)",
        [id.TA, id.mYA, { bio: "Y's bio" }],
        async (client) => {
          const bios = await client.query(
            "select id, bio from public.missionaries where id = any($1::uuid[])",
            [[id.wXA, wY()]],
          );
          expect(
            Object.fromEntries(bios.rows.map((row) => [row.id, row.bio])),
          ).toEqual({ [id.wXA]: null, [wY()]: "Y's bio" });
        },
      );
      expect(ids(written)).toEqual([wY()]);
    });

    it("the nine functions are owned by postgres, run as their caller and are executable by service_role only", async () => {
      const names = [
        "authz.workspace_assignment(uuid,uuid)",
        "public.missionary_workspace_record(uuid,uuid)",
        "public.missionary_workspace_record_write(uuid,uuid,jsonb)",
        "public.missionary_workspace_tasks(uuid,uuid)",
        "public.missionary_workspace_task_write(uuid,uuid,text,uuid,jsonb)",
        "public.missionary_workspace_activities(uuid,uuid,uuid[])",
        "public.missionary_workspace_activity_create(uuid,uuid,uuid,text,text,text,timestamptz)",
        "public.missionary_workspace_follower_requests(uuid,uuid)",
        "public.missionary_workspace_follower_request_write(uuid,uuid,text,uuid,text,text)",
      ];
      const result = await admin.query(
        `select n.name,
                pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
                and not p.prosecdef
                and pg_catalog.has_function_privilege('service_role', p.oid, 'execute')
                and not pg_catalog.has_function_privilege('anon', p.oid, 'execute')
                and not pg_catalog.has_function_privilege('authenticated', p.oid, 'execute')
                and not pg_catalog.has_function_privilege('public', p.oid, 'execute') as ok
           from unnest($1::text[]) as n(name)
           left join pg_catalog.pg_proc as p on p.oid = pg_catalog.to_regprocedure(n.name)`,
        [names],
      );
      expect(
        Object.fromEntries(result.rows.map((row) => [row.name, row.ok])),
      ).toEqual(Object.fromEntries(names.map((name) => [name, true])));
    });

    it("two sessions: a task X creates while a re-link of X's worker in A commits is refused with 40001 worker_record_changed and nothing is written; the re-link is not undone (never-3; red: the entry does not exist)", async () => {
      const pid1 = await backendPid(s1);
      const pid2 = await backendPid(s2);
      const title = `Raced ${randomUUID()}`;
      await s1.query("begin");
      await s1.query(
        "grant select, insert on public.missionary_tasks to service_role",
      );
      await s1.query("set local role service_role");
      await s2.query("begin");
      try {
        // The re-link holds the ministry_assignment_key lock of (A, X).
        await s2.query(
          "update public.missionaries set profile_id = null where id = $1",
          [id.wXA],
        );
        const create = s1
          .query(
            "select id from public.missionary_workspace_task_write($1, $2, 'create', null, $3)",
            [id.TA, id.mXA, { title }],
          )
          .then(
            () => ({ code: "answered", hint: null }) as Failure,
            (error: Failure) => error,
          );
        await waitsOn(admin, pid1, pid2);
        // Rolled back below: the fixture keeps X's worker; what matters is
        // that the create saw it commit-equivalent. A rollback would let the
        // create derive X's key again, so the re-link commits here and is
        // undone afterwards.
        await s2.query("commit");
        const outcome = await create;
        expect({ code: outcome.code, hint: outcome.hint }).toEqual(CHANGED);
      } finally {
        await s1.query("rollback");
        await s2.query("rollback").catch(() => undefined);
        await admin.query(
          "update public.missionaries set profile_id = $2 where id = $1",
          [id.wXA, id.X],
        );
      }
      const written = await admin.query(
        "select count(*)::int as n from public.missionary_tasks where title = $1",
        [title],
      );
      expect(written.rows[0].n).toBe(0);
      const keys = await admin.query(
        "select ministry_assignment_id as key from public.missionary_tasks where id = $1",
        [id.tXA],
      );
      expect(keys.rows[0].key).toBe(id.wXA);
    });

    it("two sessions: an activity X logs on a partner while a re-link of X's worker in A commits writes nothing (never-3)", async () => {
      const pid1 = await backendPid(s1);
      const pid2 = await backendPid(s2);
      const title = `Raced ${randomUUID()}`;
      await s1.query("begin");
      await s1.query(
        "grant select, insert on public.donor_activities to service_role; grant select on public.donors to service_role",
      );
      await s1.query("set local role service_role");
      await s2.query("begin");
      let answered: unknown[] | null = null;
      try {
        await s2.query(
          "update public.missionaries set profile_id = null where id = $1",
          [id.wXA],
        );
        const log = s1.query(
          "select id from public.missionary_workspace_activity_create($1, $2, $3, 'note', $4, 'Raced', now())",
          [id.TA, id.mXA, id.dXA, title],
        );
        await waitsOn(admin, pid1, pid2);
        await s2.query("commit");
        answered = (await log).rows;
      } finally {
        await s1.query("rollback");
        await s2.query("rollback").catch(() => undefined);
        await admin.query(
          "update public.missionaries set profile_id = $2 where id = $1",
          [id.wXA, id.X],
        );
      }
      expect(answered).toEqual([]);
    });
  },
);
