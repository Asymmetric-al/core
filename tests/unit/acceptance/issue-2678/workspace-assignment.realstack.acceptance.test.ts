import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  backendPid,
  waitsOrSettles,
} from "./harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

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
  ...["postXA", "postXPred", "postXOther", "postY"],
  ...["dXA2", "dXAanon", "dXArestr", "pdXA2", "pdXAanon", "pdXAr"],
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

const NOT_SET_UP = { code: "42501", hint: "worker_record_not_set_up" };
const CHANGED = { code: "40001", hint: "worker_record_changed" };

const MEMBER_USER: Record<string, Key> = {
  mXA: "X",
  mXB: "X",
  mYA: "Y",
  mU1: "U1",
  mU2: "U2",
  mU4: "U4",
  mU5: "U5",
  mU5b: "U5b",
  mZ: "Z",
  mU6: "U6",
  mS: "S",
  mR: "R",
};

const GRANTS = `
  grant select, insert, update, delete on public.missionary_tasks, public.donor_activities, public.follower_requests to service_role;
  grant select, update on public.missionaries, public.donors to service_role;
  grant select, delete on public.posts to service_role;
  grant insert on public.audit_logs to service_role;
  grant select on public.account_links, public.parties to service_role`;

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 rest part C: the workspace by assignment, on the migrated database (the resolver's five conditions; the entries' refusal, scope, key check and grants)",
  () => {
    const id = Object.fromEntries(KEYS.map((k) => [k, randomUUID()])) as Record<
      Key,
      string
    >;
    const wY = () => id.X;
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    const s1 = new pg.Client({ connectionString: ADMIN_URL });
    const s2 = new pg.Client({ connectionString: ADMIN_URL });

    type Failure = { code: string; hint: string | null; message: string };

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

    async function asCaller<T = Record<string, unknown>>(
      tenant: Key,
      membership: Key,
      sql: string,
      params: unknown[] = [],
      then?: (client: pg.Client) => Promise<void>,
    ): Promise<{ rows: T[] } | Failure> {
      const userKey = MEMBER_USER[membership]!;
      await admin.query("begin");
      try {
        await admin.query(
          "select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)",
          [
            JSON.stringify({ sub: id[userKey], role: "authenticated" }),
            JSON.stringify({
              "x-asym-tenant": id[tenant],
              "x-asym-assignment": id[membership],
            }),
          ],
        );
        await admin.query("set local role authenticated");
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
            (${q("aY")}, ${q("TA")}, ${q("dY")}, 'note', 'Y');
          insert into public.parties (id, tenant_id, display_name, security_level, public_alias) values
            (${q("pdXA2")}, ${q("TA")}, 'Shown partner of X', 'standard', null),
            (${q("pdXAanon")}, ${q("TA")}, 'Anonymous partner of X', 'standard', null),
            (${q("pdXAr")}, ${q("TA")}, 'Restricted partner of X', 'restricted', 'R. Partner');
          insert into public.donors (id, tenant_id, party_id, missionary_id, name, giving_preferences) values
            (${q("dXA2")}, ${q("TA")}, ${q("pdXA2")}, ${q("X")}, 'Shown partner of X', '{"defaultAnonymousToRecipient": false}'),
            (${q("dXAanon")}, ${q("TA")}, ${q("pdXAanon")}, ${q("X")}, 'Anonymous partner of X', '{}'),
            (${q("dXArestr")}, ${q("TA")}, ${q("pdXAr")}, ${q("X")}, 'Restricted partner of X', '{"defaultAnonymousToRecipient": false}');
          insert into public.posts (id, tenant_id, missionary_id, author_user_id, title, content, status) values
            (${q("postXA")}, ${q("TA")}, ${q("X")}, ${q("X")}, 'X''s own', '<p>x</p>', 'draft'),
            (${q("postXPred")}, ${q("TA")}, ${q("X")}, ${q("Y")}, 'A predecessor''s', '<p>p</p>', 'draft'),
            (${q("postXOther")}, ${q("TA")}, ${q("Y")}, ${q("X")}, 'X''s under Y''s key', '<p>o</p>', 'draft'),
            (${q("postY")}, ${q("TA")}, ${q("Y")}, ${q("Y")}, 'Y''s own', '<p>y</p>', 'draft');`);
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
          "audit_logs",
          "posts",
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

    it("the resolver places a caller only on all five conditions: X in A and in B, Y whose worker id is X's login, Z; never a membership asked in another organization, states 1 to 6, a staff membership or a revoked one (D-18, AL-2677: via caller-token missionary_own_workspace_record)", async () => {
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
      for (const [tenant, membership, expected] of cases) {
        const outcome = await asCaller<{ id: string }>(
          tenant,
          membership,
          "select id from public.missionary_own_workspace_record()",
        );
        if (expected === null) {
          expect(
            "rows" in outcome ? outcome.rows : outcome.code,
            `${tenant}/${membership}`,
          ).toBe("42501");
        } else {
          expect(
            rowsOf(outcome).map((r) => r.id),
            `${tenant}/${membership}`,
          ).toEqual([expected]);
        }
      }
    });

    it.each(["mU1", "mU5b", "mU6", "mS", "mR"] as const)(
      "every entry refuses %s, a membership the resolver cannot place, with 42501 (and worker_record_not_set_up hint for active unplaced missionaries), reads and writes alike, and writes nothing (D-18, AL-2677)",
      async (membership) => {
        const calls: [string, unknown[]][] = [
          ["select * from public.missionary_own_workspace_record()", []],
          [
            "select public.update_own_profile($1, '{}'::jsonb, $2::jsonb)",
            [id.TA, { bio: "dark" }],
          ],
          ["select * from public.missionary_own_tasks()", []],
          [
            "select * from public.write_missionary_task($1, 'create', null, $2::jsonb)",
            [id.TA, { title: "dark" }],
          ],
          [
            "select * from public.missionary_own_donor_activities($1)",
            [[id.dXA, id.dY]],
          ],
          [
            "select * from public.record_missionary_partner_activity($1, $2, 'note', 'dark', 'dark', now())",
            [id.TA, id.dXA],
          ],
          ["select * from public.missionary_own_follower_requests()", []],
          [
            "select * from public.decide_follower_request($1, 'update', $2, 'approved', null)",
            [id.TA, id.frXA],
          ],
          [
            "select public.delete_own_ministry_update($1, $2, null, null)",
            [id.TA, id.postXA],
          ],
          [
            "select public.update_missionary_partner($1, $2, $3::jsonb)",
            [id.TA, id.dXA2, { name: "dark" }],
          ],
        ];
        const expectNotSetUpHint =
          membership === "mU1" || membership === "mU5b" || membership === "mU6";
        for (const [sql, params] of calls) {
          const outcome = await asCaller("TA", membership, sql, params);
          if (expectNotSetUpHint) {
            expect(
              "rows" in outcome
                ? "answered"
                : { code: outcome.code, hint: outcome.hint },
              sql,
            ).toEqual(NOT_SET_UP);
          } else {
            expect("rows" in outcome ? "answered" : outcome.code, sql).toBe(
              "42501",
            );
          }
        }
        const dark = await admin.query(
          "select (select count(*) from public.missionary_tasks where title = 'dark')::int + (select count(*) from public.donor_activities where title = 'dark')::int as n",
        );
        expect(dark.rows[0].n).toBe(0);
      },
    );

    it("reads scope by organization and key: X sees only A's rows in A and B's in B, Y (worker id = X's login) only Y's; the row with no key is not shown; a task names its donor only when the donor carries the task's key (D-18, AL-2677)", async () => {
      const tasks = (tenant: Key, membership: Key) =>
        asCaller<{ id: string; donor_id: string | null }>(
          tenant,
          membership,
          "select id, donor_id from public.missionary_own_tasks()",
        );
      expect(ids(await tasks("TA", "mXA"))).toEqual([id.tXA, id.tCross].sort());
      expect(ids(await tasks("TB", "mXB"))).toEqual([id.tXB]);
      expect(ids(await tasks("TA", "mYA"))).toEqual([id.tY]);
      const donorOf = Object.fromEntries(
        rowsOf(await tasks("TA", "mXA")).map((row) => [row.id, row.donor_id]),
      );
      expect(donorOf).toEqual({ [id.tXA]: id.dXA, [id.tCross]: null });

      const requests = (tenant: Key, membership: Key) =>
        asCaller<{ id: string; donor_name: string }>(
          tenant,
          membership,
          "select id, donor_name from public.missionary_own_follower_requests()",
        );
      expect(rowsOf(await requests("TA", "mXA"))).toEqual([
        { id: id.frXA, donor_name: "Partner of X in A" },
      ]);
      expect(ids(await requests("TB", "mXB"))).toEqual([id.frXB]);
      expect(ids(await requests("TA", "mYA"))).toEqual([id.frY]);

      const activities = (tenant: Key, membership: Key) =>
        asCaller<{ id: string }>(
          tenant,
          membership,
          "select id from public.missionary_own_donor_activities($1)",
          [[id.dXA, id.dXB, id.dY]],
        );
      expect(ids(await activities("TA", "mXA"))).toEqual([id.aXA]);
      expect(ids(await activities("TB", "mXB"))).toEqual([id.aXB]);
      expect(ids(await activities("TA", "mYA"))).toEqual([id.aY]);

      const record = (tenant: Key, membership: Key) =>
        asCaller<{ id: string }>(
          tenant,
          membership,
          "select id from public.missionary_own_workspace_record()",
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

    it("writes: a task X creates in B names X's login and carries X's key in B; Y cannot edit, delete or decide X's rows, nor log on X's partner; a key in a patch is ignored; the record write changes only the caller's worker (D-18, AL-2677)", async () => {
      const created = rowsOf(
        await asCaller<{
          missionary_id: string;
          ministry_assignment_id: string;
          tenant_id: string;
        }>(
          "TB",
          "mXB",
          "select missionary_id, ministry_assignment_id, tenant_id from public.write_missionary_task($1, 'create', null, $2::jsonb)",
          [
            id.TB,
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
          await asCaller(
            "TA",
            "mYA",
            "select id from public.write_missionary_task($1, 'create', null, $2::jsonb)",
            [id.TA, { title: "Theirs", donor_id: id.dXA }],
          ),
        ),
      ).toEqual([]);

      for (const [tenant, membership, sql, params] of [
        [
          "TA",
          "mYA",
          "select id from public.write_missionary_task($1, 'update', $2, $3::jsonb)",
          [id.TA, id.tXA, { title: "Taken" }],
        ],
        [
          "TA",
          "mYA",
          "select id from public.write_missionary_task($1, 'delete', $2, '{}'::jsonb)",
          [id.TA, id.tXA],
        ],
        [
          "TA",
          "mYA",
          "select id from public.record_missionary_partner_activity($1, $2, 'note', 'Taken', 'Taken', now())",
          [id.TA, id.dXA],
        ],
        [
          "TA",
          "mYA",
          "select id from public.decide_follower_request($1, 'update', $2, 'approved', null)",
          [id.TA, id.frXA],
        ],
        [
          "TA",
          "mYA",
          "select id from public.decide_follower_request($1, 'delete', $2, null, null)",
          [id.TA, id.frXA],
        ],
        [
          "TA",
          "mXA",
          "select id from public.write_missionary_task($1, 'update', $2, $3::jsonb)",
          [id.TA, id.tXB, { title: "Taken" }],
        ],
      ] as [Key, Key, string, unknown[]][])
        expect(
          rowsOf(await asCaller(tenant, membership, sql, params)),
          sql,
        ).toEqual([]);

      const edited = rowsOf(
        await asCaller<{ title: string; ministry_assignment_id: string }>(
          "TA",
          "mXA",
          "select title, ministry_assignment_id from public.write_missionary_task($1, 'update', $2, $3::jsonb)",
          [
            id.TA,
            id.tXA,
            { title: "Edited", ministry_assignment_id: "not-a-uuid" },
          ],
        ),
      );
      expect(edited).toEqual([
        { title: "Edited", ministry_assignment_id: id.wXA },
      ]);

      const decided = rowsOf(
        await asCaller<{ id: string; status: string; donor_name: string }>(
          "TA",
          "mXA",
          "select id, status, donor_name from public.decide_follower_request($1, 'update', $2, 'approved', 'comment')",
          [id.TA, id.frXA],
        ),
      );
      expect(decided).toEqual([
        { id: id.frXA, status: "approved", donor_name: "Partner of X in A" },
      ]);

      for (const hidden of [id.dXA, id.dXAanon, id.dXArestr])
        expect(
          rowsOf(
            await asCaller(
              "TA",
              "mXA",
              "select id from public.record_missionary_partner_activity($1, $2, 'call', 'Phone Call', 'Spoke', now())",
              [id.TA, hidden],
            ),
          ),
          `D-18, fix round C2: an activity on a partner not shown (${hidden})`,
        ).toEqual([]);
      const logged = rowsOf(
        await asCaller<{ donor_id: string; tenant_id: string }>(
          "TA",
          "mXA",
          "select donor_id, tenant_id from public.record_missionary_partner_activity($1, $2, 'call', 'Phone Call', 'Spoke', now())",
          [id.TA, id.dXA2],
        ),
      );
      expect(logged).toEqual([{ donor_id: id.dXA2, tenant_id: id.TA }]);

      const written = await asCaller<{ res: { missionary: { id: string } } }>(
        "TA",
        "mYA",
        "select public.update_own_profile($1, '{}'::jsonb, $2::jsonb) as res",
        [id.TA, { bio: "Y's bio" }],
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
      expect(rowsOf(written).map((r) => r.res.missionary.id)).toEqual([wY()]);
    });

    it("the post delete entry removes only a post the caller authored under their worker's key, and writes its audit row; a predecessor's post under the key, the caller's post under another worker's key and Y's are not theirs (D-18, AL-2677)", async () => {
      const remove = (membership: Key, post: Key) =>
        asCaller<{ id: string | null }>(
          "TA",
          membership,
          "select public.delete_own_ministry_update($1, $2, null, null) as id",
          [id.TA, id[post]],
        );
      for (const [membership, post] of [
        ["mYA", "postXA"],
        ["mXA", "postXPred"],
        ["mXA", "postXOther"],
        ["mXA", "postY"],
      ] as [Key, Key][])
        expect(
          rowsOf(await remove(membership, post)),
          `${membership} ${post}`,
        ).toEqual([{ id: null }]);
      const removed = await asCaller<{ id: string | null }>(
        "TA",
        "mXA",
        "select public.delete_own_ministry_update($1, $2, '203.0.113.9', 'vitest') as id",
        [id.TA, id.postXA],
        async (client) => {
          const left = await client.query(
            "select count(*)::int as n from public.posts where id = $1",
            [id.postXA],
          );
          expect(left.rows[0].n).toBe(0);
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

    it("the partner edit entry writes only a partner of the caller's worker that is shown (explicitly not anonymous, no restricted person) in the statement that writes, and only the edit's columns (D-18, AL-2677)", async () => {
      const write = (membership: Key, donor: Key, patch: unknown) =>
        asCaller<{ id: string | null }>(
          "TA",
          membership,
          "select public.update_missionary_partner($1, $2, $3::jsonb) as id",
          [id.TA, id[donor], patch],
        );
      for (const [membership, donor] of [
        ["mYA", "dXA2"],
        ["mXA", "dXAanon"],
        ["mXA", "dXArestr"],
        ["mXA", "dY"],
        ["mXA", "dXB"],
      ] as [Key, Key][])
        expect(
          rowsOf(await write(membership, donor, { name: "Taken" })),
          `${membership} ${donor}`,
        ).toEqual([{ id: null }]);
      const edited = await asCaller<{ id: string | null }>(
        "TA",
        "mXA",
        "select public.update_missionary_partner($1, $2, $3::jsonb) as id",
        [
          id.TA,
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
              missionary_id: id.X,
              ministry_assignment_id: id.wXA,
              giving_preferences: { defaultAnonymousToRecipient: false },
              tenant_id: id.TA,
            },
          ]);
        },
      );
      expect(rowsOf(edited)).toEqual([{ id: id.dXA2 }]);
    });

    it("the twelve service_role workspace functions are retired and their caller-token replacements are executable by authenticated only (D-18, AL-2677)", async () => {
      const retired = [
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
      const retiredCheck = await admin.query(
        `select n.name, pg_catalog.to_regprocedure(n.name) is null as gone
           from unnest($1::text[]) as n(name)`,
        [retired],
      );
      expect(
        Object.fromEntries(
          retiredCheck.rows.map((row) => [row.name, row.gone]),
        ),
      ).toEqual(Object.fromEntries(retired.map((name) => [name, true])));

      const replacements = [
        "public.missionary_own_workspace_record()",
        "public.missionary_own_tasks()",
        "public.missionary_own_donor_activities(uuid[])",
        "public.missionary_own_follower_requests()",
        "public.update_own_profile(uuid,jsonb,jsonb)",
        "public.write_missionary_task(uuid,text,uuid,jsonb)",
        "public.record_missionary_partner_activity(uuid,uuid,text,text,text,timestamptz)",
        "public.decide_follower_request(uuid,text,uuid,text,text)",
        "public.update_missionary_partner(uuid,uuid,jsonb)",
        "public.delete_own_ministry_update(uuid,uuid,text,text)",
      ];
      const repCheck = await admin.query(
        `select n.name,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'execute')
                and not pg_catalog.has_function_privilege('anon', p.oid, 'execute')
                and not pg_catalog.has_function_privilege('public', p.oid, 'execute') as ok
           from unnest($1::text[]) as n(name)
           left join pg_catalog.pg_proc as p on p.oid = pg_catalog.to_regprocedure(n.name)`,
        [replacements],
      );
      expect(
        Object.fromEntries(repCheck.rows.map((row) => [row.name, row.ok])),
      ).toEqual(Object.fromEntries(replacements.map((name) => [name, true])));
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
      "update public.missionaries set profile_id = null where id = $1";
    const RACES: Record<string, Race> = {
      "a task X creates": {
        sql: "select id from public.write_missionary_task($1, 'create', null, $2::jsonb)",
        params: () => [id.TA, { title: "Raced create" }],
        seen: "select count(*)::int as n from public.missionary_tasks where title = 'Raced create'",
        seenParams: () => [],
        outcome: NOT_SET_UP,
        left: [{ n: 0 }],
      },
      "an edit X makes to a task": {
        sql: "select id from public.write_missionary_task($1, 'update', $2, $3::jsonb)",
        params: () => [id.TA, id.tXA, { title: "Raced edit" }],
        seen: "select title from public.missionary_tasks where id = $1",
        seenParams: () => [id.tXA],
        outcome: NOT_SET_UP,
        left: [{ title: "X in A" }],
      },
      "X deleting a task": {
        sql: "select id from public.write_missionary_task($1, 'delete', $2, '{}'::jsonb)",
        params: () => [id.TA, id.tXA],
        seen: "select count(*)::int as n from public.missionary_tasks where id = $1",
        seenParams: () => [id.tXA],
        outcome: NOT_SET_UP,
        left: [{ n: 1 }],
      },
      "X deciding a follower request": {
        sql: "select id from public.decide_follower_request($1, 'update', $2, 'approved', null)",
        params: () => [id.TA, id.frXA],
        seen: "select status from public.follower_requests where id = $1",
        seenParams: () => [id.frXA],
        outcome: NOT_SET_UP,
        left: [{ status: "pending" }],
      },
      "an activity X logs on a partner": {
        sql: "select id from public.record_missionary_partner_activity($1, $2, 'note', 'Raced activity', 'Raced', now())",
        params: () => [id.TA, id.dXA2],
        seen: "select count(*)::int as n from public.donor_activities where title = 'Raced activity'",
        seenParams: () => [],
        outcome: NOT_SET_UP,
        left: [{ n: 0 }],
      },
      "X deleting their update": {
        sql: "select public.delete_own_ministry_update($1, $2, null, null) as id",
        params: () => [id.TA, id.postXA],
        seen: "select count(*)::int as n from public.posts where id = $1",
        seenParams: () => [id.postXA],
        outcome: NOT_SET_UP,
        left: [{ n: 1 }],
      },
      "X editing a partner": {
        sql: "select public.update_missionary_partner($1, $2, $3::jsonb) as id",
        params: () => [id.TA, id.dXA2, { name: "Raced partner" }],
        seen: "select name from public.donors where id = $1",
        seenParams: () => [id.dXA2],
        outcome: NOT_SET_UP,
        left: [{ name: "Shown partner of X" }],
      },
      "X writing their record (it holds the worker row, as the re-link does)": {
        sql: "select public.update_own_profile($1, '{}'::jsonb, $2::jsonb) as res",
        params: () => [id.TA, { bio: "Raced bio" }],
        seen: "select bio from public.missionaries where id = $1",
        seenParams: () => [id.wXA],
        outcome: CHANGED,
        left: [{ bio: null }],
      },
    };

    it.each(Object.keys(RACES))(
      "two sessions: %s while staff unlink X's worker in A and commit is refused, and nothing is written (D-18, AL-2677: caller-token commands lock the login key or worker row and raise 42501 / 40001)",
      async (label) => {
        const race = RACES[label]!;
        const pid1 = await backendPid(s1);
        const pid2 = await backendPid(s2);
        let outcome: Promise<{ code: string; hint: string | null }> | null =
          null;
        await s1.query("begin");
        await s1.query(
          "select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)",
          [
            JSON.stringify({ sub: id.X, role: "authenticated" }),
            JSON.stringify({
              "x-asym-tenant": id.TA,
              "x-asym-assignment": id.mXA,
            }),
          ],
        );
        await s1.query("set local role authenticated");
        await s1.query("savepoint raced");
        await s2.query("begin");
        try {
          await s2.query(UNLINK_XA, [id.wXA]);
          outcome = s1.query(race.sql, race.params()).then(
            () => ({ code: "answered", hint: null }),
            (e: { code?: string; hint?: string }) => ({
              code: e.code ?? "?",
              hint: e.hint ?? null,
            }),
          );
          await waitsOrSettles(admin, outcome, pid1, pid2);
          await s2.query("commit");
          const got = await outcome;
          if (got.code !== "answered")
            await s1.query("rollback to savepoint raced");
          await s1.query("reset role");
          const left = await s1.query(race.seen, race.seenParams());
          expect({ outcome: got, left: left.rows }).toEqual({
            outcome: race.outcome,
            left: race.left,
          });
        } finally {
          await s2.query("rollback").catch(() => undefined);
          if (outcome) await outcome;
          await s1.query("rollback").catch(() => undefined);
          await admin.query(
            "update public.missionaries set profile_id = $2 where id = $1",
            [id.wXA, id.X],
          );
        }
        const keys = await admin.query(
          "select ministry_assignment_id as key from public.missionary_tasks where id = $1",
          [id.tXA],
        );
        expect(keys.rows[0].key).toBe(id.wXA);
      },
    );
  },
);
