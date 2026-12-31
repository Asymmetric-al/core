import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  readColumn,
  readRow,
  readRowId,
  readRows,
} from "../../../fixtures/pg-results";
import { backendPid, waitsOrSettles } from "../issue-2678/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  caller,
  eveOrg,
} from "../issue-2681/eve-human-commands-harness";
import type { Caller } from "../issue-2681/eve-human-commands-harness";
import { attempt } from "../issue-2681/wp8a-p2r1a-harness";
import { committing, openEveGovernance } from "./database-rules-harness";

const POLICY = { roles: { agent: {} }, subagentOverrides: {} };
const HASH = "c".repeat(64);

const PLATFORM_LOCK =
  "SELECT pg_advisory_xact_lock(hashtext('eve_model_policy:platform'))";

const POLICY_ROW =
  "SELECT 1 FROM public.eve_model_policies WHERE id = $1 FOR UPDATE";

const STALE = "P0001 stale_eve_active_model_policy";

type Policies = {
  earlier: string;
  current: string;
  left: string;
  right: string;
};

type Step = { sql: string; params: unknown[] };

const activate = (id: string, expected: string): Step => ({
  sql: "activate_eve_model_policy($1::uuid, $2::uuid",
  params: [id, expected],
});

const rollback = (expected: string): Step => ({
  sql: "rollback_eve_model_policy($1::uuid",
  params: [expected],
});

const draft = (): Step => ({
  sql: "create_eve_model_policy_draft($1::jsonb, $2",
  params: [JSON.stringify(POLICY), HASH],
});

const evaluate = (id: string): Step => ({
  sql: "evaluate_eve_model_policy_draft($1::uuid, $2, 'passed', '{}'::jsonb",
  params: [id, HASH],
});

const override = (id: string): Step => ({
  sql: `create_eve_model_budget_override($1::uuid, 'role', 'agent', 0, 0, 0, 1,
          now() + interval '1 hour', 'Incident'`,
  params: [id],
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3592: two changes of Eve's model policy at the same moment end as one change and one ordinary answer, never a deadlock (real stack, separate sessions, committed fixtures removed afterwards)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let sessions: { client: Client; pid: number }[] = [];
    let who: Caller;
    let policies: Policies;
    let governanceBefore: unknown;
    let activeBefore: string[] = [];

    beforeAll(async () => {
      await db.connect();
      governanceBefore = readColumn(
        (
          await db.query(
            "SELECT to_jsonb(g) AS row FROM public.eve_governance_state AS g WHERE id = 'global'",
          )
        ).rows[0],
        "row",
      );
      activeBefore = readRows(
        (
          await db.query(
            "SELECT id FROM public.eve_model_policies WHERE status = 'active' AND scope_type = 'platform'",
          )
        ).rows,
      ).map(readRowId);

      who = await committing(db, async () => {
        await openEveGovernance(db);

        return await caller(db, await eveOrg(db, "policy overlap"), "admin");
      });
    });

    beforeEach(async () => {
      sessions = await Promise.all(
        [1, 2].map(async () => {
          const client = new Client({ connectionString: ADMIN_URL });
          await client.connect();

          return { client, pid: await backendPid(client) };
        }),
      );

      const add = async (status: string, previous: string | null = null) =>
        readRowId(
          (
            await db.query(
              `INSERT INTO public.eve_model_policies
                 (version, status, previous_policy_id, policy, policy_hash, eval_status, created_by_profile_id)
               SELECT coalesce(max(version), 0) + 1, $1, $2::uuid, $3::jsonb, $4, 'passed', $5
                 FROM public.eve_model_policies WHERE scope_type = 'platform' RETURNING id`,
              [status, previous, JSON.stringify(POLICY), HASH, who.user],
            )
          ).rows[0],
        );

      policies = await committing(db, async () => {
        await db.query(
          "UPDATE public.eve_model_policies SET status = 'retired' WHERE status = 'active' AND scope_type = 'platform'",
        );
        const earlier = await add("retired");

        return {
          earlier,
          current: await add("active", earlier),
          left: await add("evaluated"),
          right: await add("evaluated"),
        };
      });
    });

    afterEach(async () => {
      await Promise.all(sessions.map(({ client }) => client.end()));
      await db.query(
        "DELETE FROM public.eve_model_policies WHERE created_by_profile_id = $1",
        [who.user],
      );
    });

    afterAll(async () => {
      try {
        await committing(db, async () => {
          await db.query(
            `UPDATE public.eve_governance_state AS g
                SET release_enabled = b.release_enabled, emergency_off = b.emergency_off,
                    kill_switch_state = b.kill_switch_state, policy_status = b.policy_status,
                    policy_summary = b.policy_summary, state_version = b.state_version,
                    updated_by_profile_id = b.updated_by_profile_id, updated_at = b.updated_at
               FROM jsonb_populate_record(NULL::public.eve_governance_state, $1::jsonb) AS b
              WHERE g.id = 'global'`,
            [JSON.stringify(governanceBefore)],
          );
          await db.query(
            "UPDATE public.eve_model_policies SET status = 'active' WHERE id = ANY($1::uuid[])",
            [activeBefore],
          );
          await db.query(
            "DELETE FROM public.eve_audit_events WHERE tenant_id = $1",
            [who.tenant],
          );
          await db.query("DELETE FROM authz.memberships WHERE tenant_id = $1", [
            who.tenant,
          ]);
          await db.query("DELETE FROM public.profiles WHERE id = $1", [
            who.user,
          ]);
          await db.query("DELETE FROM auth.users WHERE id = $1", [who.user]);
          await db.query("DELETE FROM public.tenants WHERE id = $1", [
            who.tenant,
          ]);
        });
      } finally {
        await db.end();
      }
    });

    async function run(client: Client, { sql, params }: Step) {
      const next = params.length;

      const answer = await committing(client, () =>
        attempt(
          client,
          `SELECT public.${sql}, $${next + 1}::uuid, $${next + 2}, $${next + 3}::uuid, 'admin',
                  $${next + 4}::uuid, 'authenticated_admin', $${next + 2}) AS r`,
          [...params, randomUUID(), who.user, who.user, who.tenant],
        ),
      );

      return answer.ok
        ? String(readColumn(answer.rows[0], "r"))
        : `${answer.code} ${answer.message}`;
    }

    async function overlap(gate: Step, steps: [Step, Step]) {
      const calls: Promise<string>[] = [];
      let holder = await backendPid(db);
      await db.query("BEGIN");

      try {
        await db.query(gate.sql, gate.params);

        for (const [index, step] of steps.entries()) {
          const session = sessions[index];

          if (session === undefined) {
            throw new Error("a session is missing");
          }

          const call = run(session.client, step);
          calls.push(call);
          await expect(
            waitsOrSettles(db, call, session.pid, holder),
          ).resolves.toBe("waiting");
          holder = session.pid;
        }
      } finally {
        await db.query("COMMIT");
        await Promise.allSettled(calls);
      }

      return await Promise.all(calls);
    }

    const governanceVersion = async () =>
      Number(
        readColumn(
          (
            await db.query(
              "SELECT state_version FROM public.eve_governance_state WHERE id = 'global'",
            )
          ).rows[0],
          "state_version",
        ),
      );

    const statuses = async () =>
      readRow(
        readColumn(
          (
            await db.query(
              `SELECT jsonb_object_agg(k.name, p.status) AS statuses
                 FROM jsonb_each_text($1::jsonb) AS k(name, id)
                 JOIN public.eve_model_policies AS p ON p.id = k.id::uuid`,
              [JSON.stringify(policies)],
            )
          ).rows[0],
          "statuses",
        ),
      );

    const activeCount = async () =>
      Number(
        readColumn(
          (
            await db.query(
              "SELECT count(*) AS n FROM public.eve_model_policies WHERE status = 'active' AND scope_type = 'platform'",
            )
          ).rows[0],
          "n",
        ),
      );

    const platformLock = (): Step => ({ sql: PLATFORM_LOCK, params: [] });
    const rowOf = (id: string): Step => ({ sql: POLICY_ROW, params: [id] });

    const LEFT_ACTIVE = {
      earlier: "retired",
      current: "retired",
      left: "active",
      right: "evaluated",
    };

    const EARLIER_ACTIVE = {
      earlier: "active",
      current: "rolled_back",
      left: "evaluated",
      right: "evaluated",
    };

    const UUID = /^[0-9a-f-]{36}$/;

    it.each([
      {
        name: "an activation and another activation",
        gate: platformLock,
        steps: (p: Policies): [Step, Step] => [
          activate(p.left, p.current),
          activate(p.right, p.current),
        ],
        second: STALE,
        after: LEFT_ACTIVE,
      },
      {
        name: "a rollback and another rollback",
        gate: platformLock,
        steps: (p: Policies): [Step, Step] => [
          rollback(p.current),
          rollback(p.current),
        ],
        second: STALE,
        after: EARLIER_ACTIVE,
      },
      {
        name: "an activation and a rollback",
        gate: platformLock,
        steps: (p: Policies): [Step, Step] => [
          activate(p.left, p.current),
          rollback(p.current),
        ],
        second: STALE,
        after: LEFT_ACTIVE,
      },
      {
        name: "a rollback and an activation",
        gate: platformLock,
        steps: (p: Policies): [Step, Step] => [
          rollback(p.current),
          activate(p.left, p.current),
        ],
        second: STALE,
        after: EARLIER_ACTIVE,
      },
      {
        name: "an activation and a new draft",
        gate: platformLock,
        steps: (p: Policies): [Step, Step] => [
          activate(p.left, p.current),
          draft(),
        ],
        second: UUID,
        after: LEFT_ACTIVE,
      },
      {
        name: "an activation and an evaluation of the same policy",
        gate: (p: Policies) => rowOf(p.left),
        steps: (p: Policies): [Step, Step] => [
          activate(p.left, p.current),
          evaluate(p.left),
        ],
        second: "P0001 stale_eve_model_policy_evaluation",
        after: LEFT_ACTIVE,
      },
      {
        name: "an activation and a budget override of the policy it replaces",
        gate: (p: Policies) => rowOf(p.current),
        steps: (p: Policies): [Step, Step] => [
          activate(p.left, p.current),
          override(p.current),
        ],
        second: "P0001 missing_eve_model_policy",
        after: LEFT_ACTIVE,
      },
    ])(
      "$name: the first succeeds and the second gets its ordinary answer",
      async ({ gate, steps, second, after }) => {
        const version = await governanceVersion();
        const answers = await overlap(gate(policies), steps(policies));

        expect(answers).toEqual(["true", expect.stringMatching(second)]);
        await expect(statuses()).resolves.toEqual(after);
        await expect(activeCount()).resolves.toBe(1);
        await expect(governanceVersion()).resolves.toBe(version + 1);
      },
      30_000,
    );
  },
);
