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

import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { enterAs } from "../issue-2681/wp8a-rest1-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  launch,
  pidOf,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  changeStaffRole,
  endAssignment,
} from "../issue-3581/assignment-legal-entities-harness";
import { createProviderSession } from "../shared/provider-session";
import {
  REFUSED,
  accountOf,
  actAsAgent,
  agentAtWork,
  grantTo,
  lockAgent,
  one,
} from "./nhi-harness";

const RIGHT = "admin.crm.manage";

const HELD = "55P03";

type World = Awaited<ReturnType<typeof agentAtWork>> & {
  operator: string;
  session: string;
};

async function setOwnFields(db: Client, agent: string, change: string) {
  await db.query(`UPDATE authz.service_accounts SET ${change} WHERE id = $1`, [
    agent,
  ]);
}

const CHANGES: readonly [
  string,
  (db: Client, world: World) => Promise<void>,
][] = [
  [
    "switching the agent off",
    (db, { claim }) => setOwnFields(db, claim.agent, "is_active = false"),
  ],
  [
    "raising the epoch",
    (db, { claim }) =>
      setOwnFields(db, claim.agent, "credential_epoch = credential_epoch + 1"),
  ],
  [
    "revoke_membership of the owner",
    async (db, { admin, owner }) => {
      await endAssignment(db, admin, owner.assignment);
    },
  ],
  [
    "change_membership_role of the owner",
    async (db, { admin, owner }) => {
      await changeStaffRole(db, admin, owner.assignment, "mobilizer");
    },
  ],
  [
    "set_tenant_status to suspended",
    async (db, { tenant, operator, session }) => {
      await db.query(
        "SELECT set_config('request.jwt.claims', $1, true), set_config('request.headers', '', true)",
        [
          JSON.stringify({
            sub: operator,
            role: "authenticated",
            aal: "aal2",
            session_id: session,
          }),
        ],
      );
      await db.query("SET LOCAL ROLE authenticated");
      await db.query(
        "SELECT public.set_tenant_status($1::uuid, 'suspended', 'AL-2311')",
        [tenant],
      );
    },
  ],
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2311: an agent's work beside a change of its authority (committed sessions)",
  () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    const work = new Client({ connectionString: ADMIN_URL });
    const change = new Client({ connectionString: ADMIN_URL });
    const sessions = [admin, work, change];
    const worlds: World[] = [];

    const world = () => {
      const current = worlds.at(-1);

      if (!current) {
        throw new Error("no world was made");
      }

      return current;
    };

    beforeAll(async () => {
      await Promise.all(sessions.map((client) => client.connect()));
    });

    beforeEach(async () => {
      await admin.query("BEGIN");
      const made = await agentAtWork(admin, RIGHT);
      const operator = randomUUID();
      await admin.query("INSERT INTO auth.users (id) VALUES ($1)", [operator]);
      await admin.query(
        "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'al-2311', 'AL-2311 suspension operator')",
        [operator],
      );
      const session = await createProviderSession(admin, operator);
      await admin.query("COMMIT");
      worlds.push({ ...made, operator, session });
      await Promise.all([work.query("BEGIN"), change.query("BEGIN")]);
    });

    afterEach(async () => {
      await Promise.all(sessions.map((client) => client.query("ROLLBACK")));

      for (const made of worlds.splice(0)) {
        await admin.query(
          "DELETE FROM authz.platform_operators WHERE user_id = $1",
          [made.operator],
        );
        await removeTenantsAndLogins(admin, {
          tenants: [made.tenant],
          users: [made.admin.user, made.owner.user, made.operator],
        });
      }

      const left = await one(
        admin,
        `SELECT (SELECT count(*)::int FROM authz.service_accounts)
              + (SELECT count(*)::int FROM authz.service_account_capability_grants) AS rows`,
      );

      if (left.rows !== 0) {
        throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
      }
    });

    afterAll(async () => {
      await Promise.all(sessions.map((client) => client.end()));
    });

    it.each(CHANGES)(
      "%s waits until the agent's work has committed, and the next work is refused",
      async (_, make) => {
        await expect(actAsAgent(work, world().claim)).resolves.toMatchObject({
          ok: true,
        });

        const pid = await pidOf(change);
        const changing = make(change, world());
        await expect(blockedBy(admin, pid)).resolves.toBe(true);

        await work.query("COMMIT");
        await changing;
        await change.query("COMMIT");

        await work.query("BEGIN");
        await expect(actAsAgent(work, world().claim)).resolves.toMatchObject(
          REFUSED,
        );
      },
    );

    it.each(CHANGES)(
      "the agent's work waits for %s, and is refused once that has committed",
      async (_, make) => {
        await make(change, world());
        const pid = await pidOf(work);
        const working = actAsAgent(work, world().claim);
        await expect(blockedBy(admin, pid)).resolves.toBe(true);

        await change.query("COMMIT");
        await expect(working).resolves.toMatchObject(REFUSED);
      },
    );

    it.each(CHANGES)(
      "the agent's work goes on when %s is taken back",
      async (_, make) => {
        await make(change, world());
        const pid = await pidOf(work);
        const working = actAsAgent(work, world().claim);
        await expect(blockedBy(admin, pid)).resolves.toBe(true);

        await change.query("ROLLBACK");
        await expect(working).resolves.toMatchObject({ ok: true });
      },
    );

    it("two works of one agent do not wait for each other", async () => {
      await expect(actAsAgent(work, world().claim)).resolves.toMatchObject({
        ok: true,
      });
      await change.query("SET LOCAL lock_timeout = '2s'");
      await expect(actAsAgent(change, world().claim)).resolves.toMatchObject({
        ok: true,
      });
    });

    it("locks the organization, then the owner's membership, then the agent", async () => {
      const { claim, owner, tenant } = world();

      const held = async (table: string, id: string) => {
        await admin.query("BEGIN");

        const answer = await launch(
          admin,
          `SELECT id FROM ${table} WHERE id = $1 FOR UPDATE NOWAIT`,
          [id],
        );

        await admin.query("ROLLBACK");

        return answer.ok ? "free" : answer.code;
      };

      const taken = async () => [
        await held("public.tenants", tenant),
        await held("authz.memberships", owner.assignment),
        await held("authz.service_accounts", claim.agent),
      ];

      const pid = await pidOf(work);

      await change.query(
        "SELECT id FROM authz.memberships WHERE id = $1 FOR UPDATE",
        [owner.assignment],
      );

      const working = actAsAgent(work, claim);
      await expect(blockedBy(admin, pid)).resolves.toBe(true);
      await expect(taken()).resolves.toEqual([HELD, HELD, "free"]);

      await change.query("ROLLBACK");
      await expect(working).resolves.toMatchObject({ ok: true });
      await expect(taken()).resolves.toEqual([HELD, HELD, HELD]);
    });

    it("refuses a grant that ended while the call waited for a lock", async () => {
      const { claim } = world();

      await change.query(
        "SELECT id FROM authz.service_accounts WHERE id = $1 FOR UPDATE",
        [claim.agent],
      );
      await admin.query(
        `UPDATE authz.service_account_capability_grants
            SET expires_at = clock_timestamp() + interval '3 seconds' WHERE service_account_id = $1`,
        [claim.agent],
      );

      const pid = await pidOf(work);
      const working = actAsAgent(work, claim);
      await expect(blockedBy(admin, pid)).resolves.toBe(true);
      await expect(
        one(
          admin,
          `SELECT a.query_start < g.expires_at AS asked_before_the_end
             FROM pg_stat_activity AS a, authz.service_account_capability_grants AS g
            WHERE a.pid = $1 AND g.service_account_id = $2`,
          [pid, claim.agent],
        ),
      ).resolves.toEqual({ asked_before_the_end: true });
      await admin.query("SELECT pg_sleep(3.1)");
      await change.query("ROLLBACK");

      await expect(working).resolves.toMatchObject(REFUSED);
    });

    it("refuses a grant that was withdrawn, with the agent's row locked, while the call waited", async () => {
      const { claim } = world();
      await change.query(
        "SELECT id FROM authz.service_accounts WHERE id = $1 FOR UPDATE",
        [claim.agent],
      );
      await change.query(
        "DELETE FROM authz.service_account_capability_grants WHERE service_account_id = $1",
        [claim.agent],
      );

      const pid = await pidOf(work);
      const working = actAsAgent(work, claim);
      await expect(blockedBy(admin, pid)).resolves.toBe(true);
      await change.query("COMMIT");

      await expect(working).resolves.toMatchObject(REFUSED);
    });

    it.each(["REPEATABLE READ", "SERIALIZABLE"])(
      "refuses to answer at %s, where a withdrawn grant would still be seen",
      async (level) => {
        const { claim, tenant } = world();
        await work.query(`SET TRANSACTION ISOLATION LEVEL ${level}`);
        await enterAs(work, "tenant_guard", tenant);

        await change.query(
          "SELECT id FROM authz.service_accounts WHERE id = $1 FOR UPDATE",
          [claim.agent],
        );
        await change.query(
          "DELETE FROM authz.service_account_capability_grants WHERE service_account_id = $1",
          [claim.agent],
        );
        await change.query("COMMIT");

        await expect(lockAgent(work, claim)).resolves.toMatchObject({
          ok: false,
          code: "25001",
          message: "read_committed_required",
        });
      },
    );

    it("answers with the owner's flag as it is after the wait, not as it was before", async () => {
      const { admin: granter, tenant } = world();
      await admin.query("BEGIN");
      const owner = await staff(admin, { tenant }, "admin");
      const agent = await accountOf(admin, owner);
      await grantTo(admin, granter, agent, { capability: RIGHT });
      await admin.query("COMMIT");

      const claim = {
        tenant,
        agent,
        owner: owner.assignment,
        epoch: 0,
        capability: RIGHT,
      };

      try {
        await changeStaffRole(change, granter, owner.assignment, "finance");
        const pid = await pidOf(work);
        await work.query("SET LOCAL ROLE tenant_guard");
        await work.query("SELECT tenant_guard.enter($1)", [tenant]);
        const working = lockAgent(work, claim);
        await expect(blockedBy(admin, pid)).resolves.toBe(true);
        await change.query("COMMIT");

        await expect(working).resolves.toMatchObject({
          ok: true,
          rows: [{ assignment_id: owner.assignment, is_tenant_admin: false }],
        });
      } finally {
        await work.query("ROLLBACK");
        await removeTenantsAndLogins(admin, {
          tenants: [tenant],
          users: [owner.user],
        });
      }
    });
  },
);
