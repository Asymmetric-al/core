import type { Outcome } from "./harness";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  backendPid,
  waitsOrSettles,
  readPgFailure,
} from "./harness";
import {
  readColumn,
  readInteger,
  readRowId,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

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
  grant select, update on public.missionaries, public.donors to service_role;
  grant select, delete on public.posts to service_role;
  grant insert on public.audit_logs to service_role;
  grant select on public.account_links, public.parties to service_role`;

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 rest part C: the workspace by assignment, on the migrated database (the resolver's five conditions; the entries' refusal, scope, key check and grants)",
  () => {
    const id = {
      TA: randomUUID(),
      TB: randomUUID(),
      X: randomUUID(),
      Y: randomUUID(),
      U1: randomUUID(),
      U2: randomUUID(),
      U4: randomUUID(),
      U5: randomUUID(),
      U5b: randomUUID(),
      Z: randomUUID(),
      U6: randomUUID(),
      S: randomUUID(),
      R: randomUUID(),
      mXA: randomUUID(),
      mXB: randomUUID(),
      mYA: randomUUID(),
      mU1: randomUUID(),
      mU2: randomUUID(),
      mU4: randomUUID(),
      mU5: randomUUID(),
      mU5b: randomUUID(),
      mZ: randomUUID(),
      mU6: randomUUID(),
      mS: randomUUID(),
      mR: randomUUID(),
      pXA: randomUUID(),
      pXB: randomUUID(),
      pY: randomUUID(),
      pU2: randomUUID(),
      pU4: randomUUID(),
      pU5: randomUUID(),
      pZ: randomUUID(),
      pU6: randomUUID(),
      pU6b: randomUUID(),
      pS: randomUUID(),
      pR: randomUUID(),
      wXA: randomUUID(),
      wXB: randomUUID(),
      wU2: randomUUID(),
      wU5: randomUUID(),
      wZ: randomUUID(),
      wU6: randomUUID(),
      wU6b: randomUUID(),
      wS: randomUUID(),
      wR: randomUUID(),
      pdXA: randomUUID(),
      pdXB: randomUUID(),
      pdY: randomUUID(),
      dXA: randomUUID(),
      dXB: randomUUID(),
      dY: randomUUID(),
      tXA: randomUUID(),
      tXB: randomUUID(),
      tY: randomUUID(),
      tNull: randomUUID(),
      tCross: randomUUID(),
      frXA: randomUUID(),
      frXB: randomUUID(),
      frY: randomUUID(),
      aXA: randomUUID(),
      aXB: randomUUID(),
      aY: randomUUID(),
      postXA: randomUUID(),
      postXPred: randomUUID(),
      postXOther: randomUUID(),
      postY: randomUUID(),
      dXA2: randomUUID(),
      dXAanon: randomUUID(),
      dXArestr: randomUUID(),
      pdXA2: randomUUID(),
      pdXAanon: randomUUID(),
      pdXAr: randomUUID(),
    };

    type Key = keyof typeof id;

    const wY = () => id.X;
    const admin = new Client({ connectionString: ADMIN_URL });
    const s1 = new Client({ connectionString: ADMIN_URL });
    const s2 = new Client({ connectionString: ADMIN_URL });

    type Failure = { code: string; hint: string | null; message: string };

    async function asService<
      T extends pg.QueryResultRow = Outcome["rows"][number],
    >(
      sql: string,
      params: unknown[] = [],
      then?: (client: Client) => Promise<void>,
    ): Promise<{ rows: T[] } | Failure> {
      await admin.query("begin");

      try {
        await admin.query(GRANTS);
        await admin.query("set local role service_role");

        try {
          const result = await admin.query<T>(sql, params);
          await admin.query("reset role");

          if (then) {
            await then(admin);
          }

          return { rows: result.rows };
        } catch (error) {
          const e = readPgFailure(error);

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
      if (!("rows" in outcome)) {
        throw new Error(`refused: ${outcome.code} ${outcome.message}`);
      }

      return outcome.rows;
    };

    const ids = (outcome: { rows: { id: string }[] } | Failure) =>
      rowsOf(outcome)
        .map((row) => row.id)
        .sort();

    async function prepareWorkspaceAssignments() {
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
          insert into public.donors (id, tenant_id, party_id, ministry_assignment_id, name) values
            (${q("dXA")}, ${q("TA")}, ${q("pdXA")}, ${q("wXA")}, 'Partner of X in A'),
            (${q("dXB")}, ${q("TB")}, ${q("pdXB")}, ${q("wXB")}, 'Partner of X in B'),
            (${q("dY")}, ${q("TA")}, ${q("pdY")}, ${q("X")}, 'Partner of Y');
          insert into public.missionary_tasks (id, tenant_id, ministry_assignment_id, donor_id, title) values
            (${q("tXA")}, ${q("TA")}, ${q("wXA")}, ${q("dXA")}, 'X in A'),
            (${q("tXB")}, ${q("TB")}, ${q("wXB")}, ${q("dXB")}, 'X in B'),
            (${q("tY")}, ${q("TA")}, ${q("X")}, ${q("dY")}, 'Y'),
            (${q("tCross")}, ${q("TA")}, ${q("wXA")}, ${q("dY")}, 'X naming Y''s partner');
          insert into public.follower_requests (id, tenant_id, ministry_assignment_id, donor_id, status) values
            (${q("frXA")}, ${q("TA")}, ${q("wXA")}, ${q("dXA")}, 'pending'),
            (${q("frXB")}, ${q("TB")}, ${q("wXB")}, ${q("dXB")}, 'pending'),
            (${q("frY")}, ${q("TA")}, ${q("X")}, ${q("dY")}, 'pending');
          insert into public.donor_activities (id, tenant_id, donor_id, type, title) values
            (${q("aXA")}, ${q("TA")}, ${q("dXA")}, 'note', 'X in A'),
            (${q("aXB")}, ${q("TB")}, ${q("dXB")}, 'note', 'X in B'),
            (${q("aY")}, ${q("TA")}, ${q("dY")}, 'note', 'Y');
          insert into public.parties (id, tenant_id, display_name, security_level, public_alias) values
            (${q("pdXA2")}, ${q("TA")}, 'Shown partner of X', 'standard', null),
            (${q("pdXAanon")}, ${q("TA")}, 'Anonymous partner of X', 'standard', null),
            (${q("pdXAr")}, ${q("TA")}, 'Restricted partner of X', 'restricted', 'R. Partner');
          insert into public.donors (id, tenant_id, party_id, ministry_assignment_id, name, giving_preferences) values
            (${q("dXA2")}, ${q("TA")}, ${q("pdXA2")}, ${q("wXA")}, 'Shown partner of X', '{"defaultAnonymousToRecipient": false}'),
            (${q("dXAanon")}, ${q("TA")}, ${q("pdXAanon")}, ${q("wXA")}, 'Anonymous partner of X', '{}'),
            (${q("dXArestr")}, ${q("TA")}, ${q("pdXAr")}, ${q("wXA")}, 'Restricted partner of X', '{"defaultAnonymousToRecipient": false}');
          insert into public.posts (id, tenant_id, ministry_assignment_id, author_user_id, title, content, status) values
            (${q("postXA")}, ${q("TA")}, ${q("wXA")}, ${q("X")}, 'X''s own', '<p>x</p>', 'draft'),
            (${q("postXPred")}, ${q("TA")}, ${q("wXA")}, ${q("Y")}, 'A predecessor''s', '<p>p</p>', 'draft'),
            (${q("postXOther")}, ${q("TA")}, ${q("X")}, ${q("X")}, 'X''s under Y''s key', '<p>o</p>', 'draft'),
            (${q("postY")}, ${q("TA")}, ${q("X")}, ${q("Y")}, 'Y''s own', '<p>y</p>', 'draft');`);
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
        keys.rows.map((row) => [readRowId(row), readColumn(row, "key")]),
      );

      expect(keyOf).toEqual({
        [id.tXA]: id.wXA,
        [id.tXB]: id.wXB,
        [id.tY]: wY(),
        [id.tCross]: id.wXA,
        [id.tNull]: null,
      });
    }

    beforeAll(prepareWorkspaceAssignments);

    afterAll(async () => {
      try {
        await admin.query("begin");

        for (const table of [
          "donor_activities",
          "follower_requests",
          "missionary_tasks",
          "audit_logs",
          "posts",
          "donors",
          "account_links",
          "missionaries",
          "parties",
          "legal_entities",
        ]) {
          await admin.query(
            `delete from public.${table} where tenant_id = any($1::uuid[])`,
            [[id.TA, id.TB]],
          );
        }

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
          [
            "select * from public.missionary_workspace_post_delete($1, $2, $3, null, null)",
            [id.postXA],
          ],
          [
            "select * from public.missionary_workspace_donor_write($1, $2, $3, $4)",
            [id.dXA2, { name: "dark" }],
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

        expect(readColumn(dark.rows[0], "n")).toBe(0);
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

    it("the released handlers answer as before: missionary_owned_tasks still lists by profile, the row with no key included and another login's row excluded (working rule 1, guard)", async () => {
      await admin.query(
        "update public.missionary_tasks set missionary_id = case when id = $3 then $2::uuid else $1::uuid end where id = any($4::uuid[])",
        [id.X, id.Y, id.tY, [id.tXA, id.tCross, id.tY]],
      );

      try {
        expect(
          ids(
            await asService<{ id: string }>(
              "select id from public.missionary_owned_tasks($1, $2, $3)",
              [id.X, id.TA, id.mXA],
            ),
          ),
        ).toEqual([id.tXA, id.tCross, id.tNull].sort());
      } finally {
        await admin.query(
          "update public.missionary_tasks set missionary_id = null where id = any($1::uuid[])",
          [[id.tXA, id.tCross, id.tY]],
        );
      }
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
        [
          "select id from public.missionary_workspace_task_write($1, $2, 'update', $3, $4)",
          [id.TA, id.mXA, id.tXB, { title: "Taken" }],
        ],
      ] as [string, unknown[]][]) {
        expect(rowsOf(await asService(sql, params)), sql).toEqual([]);
      }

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

      for (const hidden of [id.dXA, id.dXAanon, id.dXArestr]) {
        expect(
          rowsOf(
            await asService(
              "select id from public.missionary_workspace_activity_create($1, $2, $3, 'call', 'Phone Call', 'Spoke', now())",
              [id.TA, id.mXA, hidden],
            ),
          ),
          `D-18, fix round C2: an activity on a partner not shown (${hidden})`,
        ).toEqual([]);
      }

      const logged = rowsOf(
        await asService<{ donor_id: string; tenant_id: string }>(
          "select donor_id, tenant_id from public.missionary_workspace_activity_create($1, $2, $3, 'call', 'Phone Call', 'Spoke', now())",
          [id.TA, id.mXA, id.dXA2],
        ),
      );

      expect(logged).toEqual([{ donor_id: id.dXA2, tenant_id: id.TA }]);

      const written = await asService<{ id: string }>(
        "select id from public.missionary_workspace_record_write($1, $2, $3)",
        [id.TA, id.mYA, { bio: "Y's bio" }],
        async (client) => {
          const bios = await client.query(
            "select id, bio from public.missionaries where id = any($1::uuid[])",
            [[id.wXA, wY()]],
          );

          expect(
            Object.fromEntries(
              bios.rows.map((row) => [
                readColumn(row, "id"),
                readColumn(row, "bio"),
              ]),
            ),
          ).toEqual({ [id.wXA]: null, [wY()]: "Y's bio" });
        },
      );

      expect(ids(written)).toEqual([wY()]);
    });

    it("the post delete entry removes only a post the caller authored under their worker's key, and writes its audit row; a predecessor's post under the key, the caller's post under another worker's key and Y's are not theirs (C2, C3; red: the entry does not exist)", async () => {
      const remove = (membership: Key, post: Key) =>
        asService<{ id: string | null }>(
          "select public.missionary_workspace_post_delete($1, $2, $3, null, null) as id",
          [id.TA, id[membership], id[post]],
        );

      for (const [membership, post] of [
        ["mYA", "postXA"],
        ["mXA", "postXPred"],
        ["mXA", "postXOther"],
        ["mXA", "postY"],
      ] as [Key, Key][]) {
        expect(
          rowsOf(await remove(membership, post)),
          `${membership} ${post}`,
        ).toEqual([{ id: null }]);
      }

      const removed = await asService<{ id: string | null }>(
        "select public.missionary_workspace_post_delete($1, $2, $3, '203.0.113.9', 'vitest') as id",
        [id.TA, id.mXA, id.postXA],
        async (client) => {
          const left = await client.query(
            "select count(*)::int as n from public.posts where id = $1",
            [id.postXA],
          );

          expect(readInteger(readColumn(left.rows[0], "n"))).toBe(0);

          const audit = await client.query(
            "select user_id, action, resource_type, resource_id, ip_address, user_agent from public.audit_logs where tenant_id = $1 and resource_id = $2",
            [id.TA, id.postXA],
          );

          expect(audit.rows).toEqual([
            {
              user_id: id.X,
              action: "post_deleted",
              resource_type: "post",
              resource_id: id.postXA,
              ip_address: "203.0.113.9",
              user_agent: "vitest",
            },
          ]);
        },
      );

      expect(rowsOf(removed)).toEqual([{ id: id.postXA }]);
    });

    it("the partner edit entry writes only a partner of the caller's worker that is shown (explicitly not anonymous, no restricted person) in the statement that writes, and only the edit's columns (C2; red: the entry does not exist)", async () => {
      const write = (membership: Key, donor: Key, patch: unknown) =>
        asService<{ id: string | null }>(
          "select public.missionary_workspace_donor_write($1, $2, $3, $4) as id",
          [id.TA, id[membership], id[donor], patch],
        );

      for (const [membership, donor] of [
        ["mYA", "dXA2"],
        ["mXA", "dXAanon"],
        ["mXA", "dXArestr"],
        ["mXA", "dY"],
        ["mXA", "dXB"],
      ] as [Key, Key][]) {
        expect(
          rowsOf(await write(membership, donor, { name: "Taken" })),
          `${membership} ${donor}`,
        ).toEqual([{ id: null }]);
      }

      const edited = await asService<{ id: string | null }>(
        "select public.missionary_workspace_donor_write($1, $2, $3, $4) as id",
        [
          id.TA,
          id.mXA,
          id.dXA2,
          {
            name: "Edited Pat",
            phone: "555",
            tags: ["kept"],
            address: { city: "Kampala", country: "USA" },
            missionary_id: id.Y,
            ministry_assignment_id: id.wZ,
            giving_preferences: {},
            tenant_id: id.TB,
          },
        ],
        async (client) => {
          const donor = await client.query(
            "select name, phone, tags, address, missionary_id, ministry_assignment_id, giving_preferences, tenant_id from public.donors where id = $1",
            [id.dXA2],
          );

          expect(donor.rows).toEqual([
            {
              name: "Edited Pat",
              phone: "555",
              tags: ["kept"],
              address: { city: "Kampala", country: "USA" },
              missionary_id: null,
              ministry_assignment_id: id.wXA,
              giving_preferences: { defaultAnonymousToRecipient: false },
              tenant_id: id.TA,
            },
          ]);
        },
      );

      expect(rowsOf(edited)).toEqual([{ id: id.dXA2 }]);
    });

    it("the twelve functions are owned by postgres, run as their caller and are executable by service_role only", async () => {
      const names = [
        "authz.workspace_assignment(uuid,uuid)",
        "authz.workspace_place_for_write(uuid,uuid)",
        "public.missionary_workspace_post_delete(uuid,uuid,uuid,text,text)",
        "public.missionary_workspace_donor_write(uuid,uuid,uuid,jsonb)",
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
        Object.fromEntries(
          result.rows.map((row) => [
            readColumn(row, "name"),
            readColumn(row, "ok"),
          ]),
        ),
      ).toEqual(Object.fromEntries(names.map((name) => [name, true])));
    });

    type Race = {
      sql: string;
      params: () => unknown[];
      seen: string;
      seenParams: () => unknown[];
      outcome: { code: string; hint: string | null };
      left: unknown[];
    };

    const UNLINK_XA =
      "with unlinked as (delete from public.account_links where tenant_id = $1 and user_id = $2 returning party_id) update public.missionaries set profile_id = null where tenant_id = $1 and party_id in (select party_id from unlinked)";

    const RACES: Record<string, Race> = {
      "a task X creates": {
        sql: "select id from public.missionary_workspace_task_write($1, $2, 'create', null, $3)",
        params: () => [id.TA, id.mXA, { title: "Raced create" }],
        seen: "select count(*)::int as n from public.missionary_tasks where title = 'Raced create'",
        seenParams: () => [],
        outcome: NOT_SET_UP,
        left: [{ n: 0 }],
      },
      "an edit X makes to a task": {
        sql: "select id from public.missionary_workspace_task_write($1, $2, 'update', $3, $4)",
        params: () => [id.TA, id.mXA, id.tXA, { title: "Raced edit" }],
        seen: "select title from public.missionary_tasks where id = $1",
        seenParams: () => [id.tXA],
        outcome: NOT_SET_UP,
        left: [{ title: "X in A" }],
      },
      "X deleting a task": {
        sql: "select id from public.missionary_workspace_task_write($1, $2, 'delete', $3, '{}')",
        params: () => [id.TA, id.mXA, id.tXA],
        seen: "select count(*)::int as n from public.missionary_tasks where id = $1",
        seenParams: () => [id.tXA],
        outcome: NOT_SET_UP,
        left: [{ n: 1 }],
      },
      "X deciding a follower request": {
        sql: "select id from public.missionary_workspace_follower_request_write($1, $2, 'update', $3, 'approved', null)",
        params: () => [id.TA, id.mXA, id.frXA],
        seen: "select status from public.follower_requests where id = $1",
        seenParams: () => [id.frXA],
        outcome: NOT_SET_UP,
        left: [{ status: "pending" }],
      },
      "an activity X logs on a partner": {
        sql: "select id from public.missionary_workspace_activity_create($1, $2, $3, 'note', 'Raced activity', 'Raced', now())",
        params: () => [id.TA, id.mXA, id.dXA2],
        seen: "select count(*)::int as n from public.donor_activities where title = 'Raced activity'",
        seenParams: () => [],
        outcome: NOT_SET_UP,
        left: [{ n: 0 }],
      },
      "X deleting their update": {
        sql: "select public.missionary_workspace_post_delete($1, $2, $3, null, null) as id",
        params: () => [id.TA, id.mXA, id.postXA],
        seen: "select count(*)::int as n from public.posts where id = $1",
        seenParams: () => [id.postXA],
        outcome: NOT_SET_UP,
        left: [{ n: 1 }],
      },
      "X editing a partner": {
        sql: "select public.missionary_workspace_donor_write($1, $2, $3, $4) as id",
        params: () => [id.TA, id.mXA, id.dXA2, { name: "Raced partner" }],
        seen: "select name from public.donors where id = $1",
        seenParams: () => [id.dXA2],
        outcome: NOT_SET_UP,
        left: [{ name: "Shown partner of X" }],
      },
      "X writing their record (it holds the worker row, as the re-link does)": {
        sql: "select id from public.missionary_workspace_record_write($1, $2, $3)",
        params: () => [id.TA, id.mXA, { bio: "Raced bio" }],
        seen: "select bio from public.missionaries where id = $1",
        seenParams: () => [id.wXA],
        outcome: CHANGED,
        left: [{ bio: null }],
      },
    };

    it.each(Object.keys(RACES))(
      "two sessions: %s while staff unlink X's worker in A and commit is refused, and nothing is written (never-3; C6: the writers take the login's key lock before they place, so the unplaced answer is 55000; the record write, which holds the worker row, 40001; D-18, AL-2678 worker-keys expand: derivation triggers ended per docs/security/tenant-guard.md so the non-record races take ministry_assignment_key explicitly in the unlink session to prove workspace_place_for_write still serializes on that lock while record_write still serializes on the worker row alone)",
      async (label) => {
        const race = RACES[label];

        if (!race) {
          throw new Error(`Unknown race ${label}`);
        }

        const pid1 = await backendPid(s1);
        const pid2 = await backendPid(s2);

        let outcome: Promise<{ code: string; hint: string | null }> | null =
          null;

        await s1.query("begin");
        await s1.query(GRANTS);
        await s1.query("set local role service_role");
        await s1.query("savepoint raced");
        await s2.query("begin");

        try {
          if (race.outcome !== CHANGED) {
            await s2.query(
              "select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ministry_assignment_key'), pg_catalog.hashtext($1::text || ':' || $2::text))",
              [id.TA, id.X],
            );
          }

          await s2.query(UNLINK_XA, [id.TA, id.X]);
          outcome = s1.query(race.sql, race.params()).then(
            () => ({ code: "answered", hint: null }),
            (error: unknown) => {
              const failure = readPgFailure(error);

              return {
                code: failure.code ?? "?",
                hint: failure.hint ?? null,
              };
            },
          );
          await waitsOrSettles(admin, outcome, pid1, pid2);
          await s2.query("commit");
          const got = await outcome;

          if (got.code !== "answered") {
            await s1.query("rollback to savepoint raced");
          }

          await s1.query("reset role");
          const left = await s1.query(race.seen, race.seenParams());
          expect({ outcome: got, left: left.rows }).toEqual({
            outcome: race.outcome,
            left: race.left,
          });
        } finally {
          await s2.query("rollback").catch(() => undefined);

          if (outcome) {
            await outcome;
          }

          await s1.query("rollback").catch(() => undefined);
          await admin.query(
            "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation') on conflict do nothing",
            [id.TA, id.X, id.pXA],
          );
          await admin.query(
            "update public.missionaries set profile_id = $2 where id = $1",
            [id.wXA, id.X],
          );
        }

        const keys = await admin.query(
          "select ministry_assignment_id as key from public.missionary_tasks where id = $1",
          [id.tXA],
        );

        expect(readColumn(keys.rows[0], "key")).toBe(id.wXA);
      },
    );
  },
);
