import { randomUUID } from "node:crypto";

import {
  array,
  assert,
  asyncProperty,
  constantFrom,
  integer,
  record,
} from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { resolveServiceAccountCeiling } from "../../../../packages/api/src/principal/service-account";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  enterAs,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import {
  changeStaffRole,
  endAssignment,
} from "../issue-3581/assignment-legal-entities-harness";
import { depsIn, refOf } from "./nhi-ceiling-reader";
import {
  LIVE_AGENT_CHECK,
  REFUSED,
  STOPPED_FIELDS,
  accountOf,
  actAsAgent,
  agentAtWork,
  agentProofBackward,
  exchangesBackward,
  agentProofForward,
  exchangesForward,
  grantTo,
  limitStopBackward,
  limitStopForward,
  liveAgentBackward,
  liveAgentForward,
  lockAgent,
  lockAgentOrThrow,
  memberOf,
  offerToAgents,
  one,
  organization,
  queueAuditBackward,
  queueAuditForward,
} from "./nhi-harness";
import type { AgentClaim } from "./nhi-harness";

const RIGHT = "admin.crm.manage";

const OFFERED = [
  RIGHT,
  "admin.reports.view",
  "sites.manage",
  "partners.add",
  "care.access",
  "retired.right",
];

const MISSING = { ok: false, code: "22023" };

const STOPPED = {
  is_active: false,
  stopped_at: "2027-01-01T00:00:00Z",
  stop_cause: "person",
};

const HOUR = 3_600_000;

const WORLDS = 300;

type World = Awaited<ReturnType<typeof agentAtWork>>;

const setTenantStatus = (db: Client, tenant: string, status: string) =>
  db.query("UPDATE public.tenants SET status = $2 WHERE id = $1", [
    tenant,
    status,
  ]);

const CONDITIONS: readonly [
  string,
  (db: Client, world: World) => Promise<Partial<AgentClaim>>,
][] = [
  [
    "the organization is suspended",
    async (db, { tenant }) => {
      await setTenantStatus(db, tenant, "suspended");

      return {};
    },
  ],
  [
    "the organization is closed",
    async (db, { tenant }) => {
      await setTenantStatus(db, tenant, "closed");

      return {};
    },
  ],
  [
    "the owner's membership is ended",
    async (db, { admin, owner }) => {
      await endAssignment(db, admin, owner.assignment);

      return {};
    },
  ],
  [
    "the owner's membership is set inactive",
    async (db, { owner }) => {
      await db.query(
        "UPDATE authz.memberships SET is_active = false WHERE id = $1",
        [owner.assignment],
      );

      return {};
    },
  ],
  [
    "the owner moved to another team, although they are still staff",
    async (db, { admin, owner }) => {
      await changeStaffRole(db, admin, owner.assignment, "mobilizer");

      return {};
    },
  ],
  [
    "the membership named is that of another person with the same right",
    async (db, { tenant }) => ({
      owner: (await staff(db, { tenant }, "finance")).assignment,
    }),
  ],
  [
    "the membership named does not exist",
    async () => await Promise.resolve({ owner: randomUUID() }),
  ],
  [
    "the agent does not exist",
    async () => await Promise.resolve({ agent: randomUUID() }),
  ],
  [
    "the agent is switched off",
    async (db, { claim }) => {
      await db.query(
        `UPDATE authz.service_accounts SET ${STOPPED_FIELDS} WHERE id = $1`,
        [claim.agent],
      );

      return {};
    },
  ],
  [
    "the epoch is one below",
    async (db, { claim }) => {
      await db.query(
        "UPDATE authz.service_accounts SET credential_epoch = 1 WHERE id = $1",
        [claim.agent],
      );

      return {};
    },
  ],
  ["the epoch is one above", async () => await Promise.resolve({ epoch: 1 })],
  [
    "the agent was not given the right, although its owner holds it",
    async () => await Promise.resolve({ capability: "admin.reports.view" }),
  ],
  [
    "the right was given to another agent of the same owner",
    async (db, { owner }) => ({ agent: await accountOf(db, owner) }),
  ],
  [
    "the grant has ended",
    async (db, { claim }) => {
      await db.query(
        `UPDATE authz.service_account_capability_grants
            SET expires_at = clock_timestamp() - interval '1 second' WHERE service_account_id = $1`,
        [claim.agent],
      );

      return {};
    },
  ],
  [
    "the right was taken off the list of what an agent may have",
    async (db) => {
      await offerToAgents(
        db,
        OFFERED.filter((right) => right !== RIGHT),
      );

      return {};
    },
  ],
  [
    "the agent was given the right, but its owner does not hold it",
    async (db, { admin, claim }) => {
      await grantTo(db, admin, claim.agent, { capability: "sites.manage" });

      return { capability: "sites.manage" };
    },
  ],
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2311: the one check that an agent may act now",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inOfferedTx = (work: () => Promise<void>) =>
      inTx(db, async () => {
        await offerToAgents(db, OFFERED);
        await work();
      });

    it("allows what the owner holds and the agent was given, and nothing else, from one moment to the next", () =>
      inOfferedTx(async () => {
        const { tenant, admin } = await organization(db);
        const owner = await staff(db, { tenant }, "admin");
        const agent = await accountOf(db, owner);

        const [ownerOnly, both, ended, agentOnly] = [
          RIGHT,
          "sites.manage",
          "admin.reports.view",
          "partners.add",
        ];

        await grantTo(db, admin, agent, { capability: both });
        await grantTo(db, admin, agent, { capability: agentOnly });
        await grantTo(db, admin, agent, {
          capability: ended,
          expires_at: new Date(Date.now() - 24 * HOUR).toISOString(),
        });

        const allowed = async () => {
          const answers: string[] = [];

          for (const capability of [ownerOnly, both, ended, agentOnly]) {
            const { ok } = await actAsAgent(db, {
              tenant,
              agent,
              owner: owner.assignment,
              epoch: 0,
              capability,
            });

            answers.push(...(ok ? [capability] : []));
          }

          await role(db, null);

          return answers;
        };

        await expect(
          one(db, "SELECT authz.assignment_capabilities($1) @> $2 AS held", [
            owner.assignment,
            [ownerOnly, both, ended],
          ]),
        ).resolves.toEqual({ held: true });
        await expect(allowed()).resolves.toEqual([both]);

        await expect(
          changeStaffRole(db, admin, owner.assignment, "finance"),
        ).resolves.toBe(owner.assignment);
        await expect(allowed()).resolves.toEqual([]);

        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_tenant_admin = true WHERE id = $1",
          [owner.assignment],
        );
        await expect(allowed()).resolves.toEqual([]);
      }));

    it("answers with the owner's context, as a command of the owner has it", () =>
      inOfferedTx(async () => {
        const { claim, owner, tenant } = await agentAtWork(db, RIGHT);

        await expect(actAsAgent(db, claim)).resolves.toEqual({
          ok: true,
          rows: [
            {
              actor_id: owner.user,
              tenant_id: tenant,
              assignment_id: owner.assignment,
              role: "staff",
              staff_role: "finance",
              is_tenant_admin: false,
            },
          ],
        });
      }));

    it("allows an agent of a missionary the missionary's own right", () =>
      inOfferedTx(async () => {
        const { tenant, admin } = await organization(db);
        const missionary = await memberOf(db, tenant, "missionary");
        const agent = await accountOf(db, missionary);
        await grantTo(db, admin, agent, { capability: "partners.add" });

        await expect(
          actAsAgent(db, {
            tenant,
            agent,
            owner: missionary.assignment,
            epoch: 0,
            capability: "partners.add",
          }),
        ).resolves.toMatchObject({
          ok: true,
          rows: [{ role: "missionary", staff_role: null }],
        });
      }));

    it("allows a grant that ends later", () =>
      inOfferedTx(async () => {
        const { claim } = await agentAtWork(db, RIGHT);
        await db.query(
          `UPDATE authz.service_account_capability_grants
              SET expires_at = clock_timestamp() + interval '1 hour' WHERE service_account_id = $1`,
          [claim.agent],
        );
        await expect(actAsAgent(db, claim)).resolves.toMatchObject({
          ok: true,
        });
      }));

    it.each(CONDITIONS)(
      "refuses, with the one text and no reason, when %s",
      (_, change) =>
        inOfferedTx(async () => {
          const world = await agentAtWork(db, RIGHT);
          await expect(actAsAgent(db, world.claim)).resolves.toMatchObject({
            ok: true,
          });
          await role(db, null);
          const claim = { ...world.claim, ...(await change(db, world)) };
          await enterAs(db, "tenant_guard", world.tenant);
          await expect(lockAgentOrThrow(db, claim)).rejects.toMatchObject({
            code: REFUSED.code,
            message: REFUSED.message,
            detail: undefined,
            hint: undefined,
            constraint: undefined,
          });
        }),
    );

    it.each<[string, Partial<AgentClaim>]>([
      ["organization", { tenant: null }],
      ["agent", { agent: null }],
      ["owner", { owner: null }],
      ["epoch", { epoch: null }],
      ["right", { capability: null }],
      ["right (empty)", { capability: "" }],
      ["right (blank)", { capability: " \t\n" }],
    ])("asks for the missing %s", (_, change) =>
      inOfferedTx(async () => {
        const { claim, tenant } = await agentAtWork(db, RIGHT);
        await enterAs(db, "tenant_guard", tenant);
        await expect(
          lockAgent(db, { ...claim, ...change }),
        ).resolves.toMatchObject(MISSING);
      }),
    );

    it("does not take a missionary's agent for allowed when no right is named", () =>
      inOfferedTx(async () => {
        const { tenant } = await organization(db);
        const missionary = await memberOf(db, tenant, "missionary");
        const agent = await accountOf(db, missionary);

        await expect(
          actAsAgent(db, {
            tenant,
            agent,
            owner: missionary.assignment,
            epoch: 0,
            capability: null,
          }),
        ).resolves.toMatchObject(MISSING);
      }));

    it("refuses across organizations with the one text, whichever part is foreign", () =>
      inOfferedTx(async () => {
        const [here, there] = [
          await agentAtWork(db, RIGHT),
          await agentAtWork(db, RIGHT),
        ];

        const mixed = [
          { ...here.claim, agent: there.claim.agent },
          { ...here.claim, owner: there.claim.owner },
          { ...there.claim, tenant: here.tenant },
        ];

        for (const claim of mixed) {
          await expect(actAsAgent(db, claim)).resolves.toMatchObject(REFUSED);
        }

        await enterAs(db, "tenant_guard", here.tenant);
        await expect(lockAgent(db, there.claim)).resolves.toMatchObject(
          REFUSED,
        );

        await db.query("SELECT set_config('app.current_tenant_id', '', true)");
        await expect(lockAgent(db, here.claim)).resolves.toMatchObject(REFUSED);

        await role(db, null);
        await expect(lockAgent(db, here.claim)).resolves.toMatchObject(REFUSED);

        await enterAs(db, "tenant_guard", there.tenant);
        await role(db, null);
        await expect(lockAgent(db, here.claim)).resolves.toMatchObject(REFUSED);
      }));

    it("is an invoker with an empty path that only the guard may execute", async () => {
      await expect(
        one(
          db,
          `SELECT p.proowner::regrole::text AS owner, p.prosecdef AS definer, p.provolatile::text AS volatility,
                  p.proconfig AS config, p.prorettype::regtype::text AS returns,
                  ARRAY(SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                          FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) AS a ORDER BY 1) AS holders
             FROM pg_proc AS p WHERE p.oid = $1::regprocedure`,
          [LIVE_AGENT_CHECK],
        ),
      ).resolves.toEqual({
        owner: "postgres",
        definer: false,
        volatility: "v",
        config: ['search_path=""'],
        returns: "tenant_guard.command_context",
        holders: ["postgres", "tenant_guard"],
      });
    });

    it("goes away with the two rollbacks, and leaves nobody a privilege or a policy", () =>
      inOfferedTx(async () => {
        const present = () =>
          one(
            db,
            `SELECT to_regprocedure($1) IS NOT NULL AS check,
                    has_table_privilege('tenant_guard', 'authz.service_accounts', 'SELECT') AS reads_agents,
                    has_table_privilege('tenant_guard', 'authz.service_account_capability_grants', 'SELECT') AS reads_grants,
                    has_any_column_privilege('tenant_guard', 'authz.service_accounts', 'UPDATE') AS locks,
                    (SELECT count(*)::int FROM pg_policy
                      WHERE polrelid IN ('authz.service_accounts'::regclass,
                                         'authz.service_account_capability_grants'::regclass)) AS policies`,
            [LIVE_AGENT_CHECK],
          );

        const all = {
          check: true,
          reads_agents: true,
          reads_grants: true,
          locks: true,
          policies: 2,
        };

        await expect(present()).resolves.toEqual(all);
        await db.query(exchangesBackward());
        await db.query(agentProofBackward());
        await db.query(queueAuditBackward());
        await db.query(limitStopBackward());
        await db.query(liveAgentBackward());
        await expect(present()).resolves.toEqual({
          check: false,
          reads_agents: false,
          reads_grants: false,
          locks: false,
          policies: 0,
        });
        await db.query(liveAgentForward());
        await db.query(limitStopForward());
        await db.query(queueAuditForward());
        await db.query(agentProofForward());
        await db.query(exchangesForward());
        await expect(present()).resolves.toEqual(all);
      }));

    describe("beside the resolver that explains a refusal", () => {
      const KEYS = [
        RIGHT,
        "admin.reports.view",
        "sites.manage",
        "partners.add",
        "care.access",
      ] as const;

      const rarely = integer({ min: 0, max: 11 }).map((n) => n === 0);

      const worlds = record({
        owner: constantFrom(
          "admin" as const,
          "finance" as const,
          "mobilizer" as const,
          "development" as const,
          "member_care" as const,
          "missionary" as const,
          "donor" as const,
        ),
        grants: array(
          record({
            capability: constantFrom(...KEYS),
            end: constantFrom(null, null, HOUR, -HOUR),
          }),
          { maxLength: 5 },
        ),
        suspended: rarely,
        ownerEnded: rarely,
        switchedOff: rarely,
        otherEpoch: rarely,
        otherOwner: rarely,
      });

      it(
        "gives the resolver's answer for each right, in a few hundred random worlds",
        () =>
          inOfferedTx(async () => {
            const { tenant, admin } = await organization(db);
            const stranger = await staff(db, { tenant }, "admin");
            const counts = { allowed: 0, refused: 0 };

            await assert(
              asyncProperty(worlds, async (world) => {
                await db.query("SAVEPOINT world");

                try {
                  const owner =
                    world.owner === "missionary" || world.owner === "donor"
                      ? await memberOf(db, tenant, world.owner)
                      : await staff(db, { tenant }, world.owner);

                  const agent = await accountOf(db, owner, {
                    ...(world.switchedOff && STOPPED),
                    credential_epoch: world.otherEpoch ? 1 : 0,
                  });

                  const grants = new Map(
                    world.grants.map(({ capability, end }) => [
                      capability,
                      end,
                    ]),
                  );

                  for (const [capability, end] of grants) {
                    await grantTo(db, admin, agent, {
                      capability,
                      expires_at:
                        end === null
                          ? null
                          : new Date(Date.now() + end).toISOString(),
                    });
                  }

                  if (world.ownerEnded) {
                    await db.query(
                      "UPDATE authz.memberships SET is_active = false WHERE id = $1",
                      [owner.assignment],
                    );
                  }

                  if (world.suspended) {
                    await setTenantStatus(db, tenant, "suspended");
                  }

                  const { assignment } = world.otherOwner ? stranger : owner;

                  const ceiling = await resolveServiceAccountCeiling(
                    refOf({ tenant, assignment }, agent),
                    depsIn(db, tenant),
                  );

                  const allowed: string[] = [];

                  for (const capability of KEYS) {
                    const { ok } = await actAsAgent(db, {
                      tenant,
                      agent,
                      owner: assignment,
                      epoch: 0,
                      capability,
                    });

                    if (ok) {
                      allowed.push(capability);
                    }
                  }

                  counts.allowed += allowed.length;
                  counts.refused += KEYS.length - allowed.length;
                  expect(allowed.toSorted()).toEqual([...ceiling].toSorted());
                } finally {
                  await db.query("ROLLBACK TO SAVEPOINT world");
                }
              }),
              { numRuns: WORLDS, seed: 2311 },
            );

            expect(counts.allowed).toBeGreaterThan(WORLDS / 5);
            expect(counts.refused).toBeGreaterThan(WORLDS);
          }),
        240_000,
      );

      it("judges only the right it is asked about, while a stored right the app does not know empties the resolver's ceiling", () =>
        inOfferedTx(async () => {
          const { admin, claim, owner, tenant } = await agentAtWork(db, RIGHT);
          await grantTo(db, admin, claim.agent, {
            capability: "retired.right",
          });

          await expect(
            resolveServiceAccountCeiling(
              refOf(owner, claim.agent),
              depsIn(db, tenant),
            ),
          ).resolves.toEqual(new Set());
          await expect(actAsAgent(db, claim)).resolves.toMatchObject({
            ok: true,
          });
          await expect(
            actAsAgent(db, { ...claim, capability: "retired.right" }),
          ).resolves.toMatchObject(REFUSED);
        }));
    });

    it("names the owner by the membership's row, never by an argument", async () => {
      const row = readRow(
        await one(
          db,
          "SELECT pg_get_function_identity_arguments($1::regprocedure) AS arguments",
          [LIVE_AGENT_CHECK],
        ),
      );

      expect(row.arguments).toBe(
        "p_tenant_id uuid, p_agent_id uuid, p_owner_assignment_id uuid, p_credential_epoch bigint, p_capability text",
      );
    });
  },
);
