import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  test,
} from "vitest";

import { EVE_ACTION_CATALOG } from "../../../../packages/api/src/eve/approval-budget/catalog";
import { readRow, readRowId, readRows } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  eveOrg,
  inTx,
  verifiedOperator,
} from "../issue-2681/eve-human-commands-harness";
import type { Caller } from "../issue-2681/eve-human-commands-harness";
import { backendPid, waitsOrSettles } from "../issue-2678/harness";
import {
  GOVERNANCE_ROW,
  asService,
  committing,
  eveSession,
  eveSwitch,
  heldAgainst,
  openEveGovernance,
  tableWrites,
} from "./database-rules-harness";

const REVIEW = "engineering.review_artifact.write";
const GIFT_WRITE = "product.donor.write";
const TARGET = "rule:check";

const LIMITS = {
  additional_requests: 1000,
  additional_usd_micros: 100_000_000,
  additional_input_tokens: 2_000_000,
  additional_output_tokens: 2_000_000,
};

const NOTHING = {
  additional_requests: 0,
  additional_usd_micros: 0,
  additional_input_tokens: 0,
  additional_output_tokens: 0,
};

const COSTS = [
  ["requests", 1],
  ["usd_micros", 1000],
  ["input_tokens", 100],
  ["output_tokens", 50],
] as const;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "Eve acts only inside its governance, approval and budget rules, whichever migration last changed them (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const keeper = new Client({ connectionString: ADMIN_URL });
    let governance: ReturnType<typeof readRow> | undefined;

    async function restoreGovernance() {
      if (governance) {
        await keeper.query(
          `UPDATE public.eve_governance_state
              SET release_enabled = $1, emergency_off = $2, policy_status = $3, kill_switch_state = $4
            WHERE id = 'global'`,
          [
            governance.release_enabled,
            governance.emergency_off,
            governance.policy_status,
            governance.kill_switch_state,
          ],
        );
      }
    }

    beforeAll(async () => {
      await keeper.connect();
      governance = readRow(
        (
          await keeper.query(
            `SELECT release_enabled, emergency_off, policy_status, kill_switch_state
               FROM public.eve_governance_state WHERE id = 'global'`,
          )
        ).rows[0],
      );
      await db.connect();
    });

    afterAll(async () => {
      try {
        await db.end();
      } finally {
        await restoreGovernance();
        await keeper.end();
      }
    });

    async function side(label: string, client = db) {
      const who = await verifiedOperator(client, await eveOrg(client, label));

      return { ...who, session: await eveSession(client, who) };
    }

    type Side = Awaited<ReturnType<typeof side>>;

    const result = (answer: Awaited<ReturnType<typeof asService>>) =>
      answer.ok ? readRow(answer.rows[0]?.r) : { refused: answer.message };

    const approvalConsult = async (
      who: Caller,
      action: string,
      approval: string | null = null,
      client = db,
    ) =>
      result(
        await asService(
          client,
          `SELECT public.consult_eve_approval_budget_policy($1, $2, $3::uuid, gen_random_uuid(),
                    gen_random_uuid(), $4::text, $4::uuid, 'admin', $5::uuid, 'authenticated_admin', $4::text) AS r`,
          [action, TARGET, approval, who.user, who.tenant],
        ),
      );

    const runtime = {
      consult_eve_runtime_budget_policy: async (
        who: Pick<Side, "tenant" | "user" | "session">,
        action: string,
        client = db,
      ) =>
        result(
          await asService(
            client,
            `SELECT public.consult_eve_runtime_budget_policy($1, $2, gen_random_uuid(),
                      gen_random_uuid(), $3, $4, $5::uuid) AS r`,
            [action, TARGET, who.session, who.user, who.tenant],
          ),
        ),
      consult_eve_runtime_budget_for_session: async (
        who: Side,
        action: string,
        client = db,
      ) =>
        result(
          await asCaller(
            client,
            who,
            `SELECT public.consult_eve_runtime_budget_for_session($1::uuid, $2, $3,
                      gen_random_uuid(), gen_random_uuid(), $4) AS r`,
            [who.tenant, action, TARGET, who.session],
          ),
        ),
    };

    const approve = async (
      who: Caller,
      more: Record<string, string> = {},
      client = db,
    ) =>
      readRowId(
        (
          await client.query(
            `INSERT INTO public.eve_action_approvals
               (tenant_id, action_id, target_key, trust_zone, approval_level, status,
                requested_by_profile_id, used_at, expires_at)
             VALUES ($1, $2, $3, 'product_admin', $4, $5, $6, $7::timestamptz, now() + $8::interval)
             RETURNING id`,
            [
              more.tenant ?? who.tenant,
              more.action ?? GIFT_WRITE,
              more.target ?? TARGET,
              more.level ?? "strict",
              more.status ?? "approved",
              who.user,
              more.used ?? null,
              more.lasts ?? "1 hour",
            ],
          )
        ).rows[0],
      );

    const removeSide = (who: Side) =>
      committing(keeper, async () => {
        for (const table of [
          "public.eve_policy_decisions",
          "public.eve_action_approvals",
          "public.eve_policy_tracer_artifacts",
          "public.eve_session_ownership",
          "public.eve_budget_usage_windows",
          "public.eve_audit_events",
          "authz.memberships",
        ]) {
          await keeper.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [
            who.tenant,
          ]);
        }

        for (const [table, column] of [
          ["authz.platform_operators", "user_id"],
          ["auth.sessions", "user_id"],
          ["public.profiles", "id"],
          ["auth.users", "id"],
        ] as const) {
          await keeper.query(`DELETE FROM ${table} WHERE ${column} = $1`, [
            who.user,
          ]);
        }

        await keeper.query("DELETE FROM public.tenants WHERE id = $1", [
          who.tenant,
        ]);
      });

    async function withCommittedSide(
      work: (who: Side, client: Client, other: Client) => Promise<void>,
    ) {
      const client = new Client({ connectionString: ADMIN_URL });
      const other = new Client({ connectionString: ADMIN_URL });
      const pids: number[] = [];
      let committed: Side | undefined;

      onTestFinished(async () => {
        await keeper.query(
          "SELECT pg_terminate_backend(pid, 10000) FROM unnest($1::int[]) AS pid",
          [pids],
        );
        await restoreGovernance();

        if (committed) {
          await removeSide(committed);
        }
      });

      for (const connection of [client, other]) {
        connection.on("error", () => undefined);
        await connection.connect();
        pids.push(await backendPid(connection));
      }

      const who = await committing(client, async () => {
        await openEveGovernance(client);
        committed = await side("committed", client);

        return committed;
      });

      await work(who, client, other);
    }

    const runtimeDoors = [
      "consult_eve_runtime_budget_policy",
      "consult_eve_runtime_budget_for_session",
    ] as const;

    const doors = [
      "consult_eve_approval_budget_policy",
      ...runtimeDoors,
    ] as const;

    const consult = (
      door: (typeof doors)[number],
      who: Side,
      action = REVIEW,
      client = db,
    ) =>
      door === "consult_eve_approval_budget_policy"
        ? approvalConsult(who, action, null, client)
        : runtime[door](who, action, client);

    const spent = async (who: Caller, client = db) =>
      readRows(
        (
          await client.query(
            `SELECT b.scope_type || ':' || b.scope_id AS budget, u.used_requests::int AS requests,
                    u.used_usd_micros::int AS usd_micros, u.used_input_tokens::int AS input_tokens,
                    u.used_output_tokens::int AS output_tokens
               FROM public.eve_budget_usage_windows AS u
               JOIN public.eve_operational_budgets AS b ON b.id = u.budget_id
              WHERE u.tenant_id = $1 AND u.used_requests > 0
                AND u.window_started_at > now() - interval '1 day'
              ORDER BY 1, u.window_started_at`,
            [who.tenant],
          )
        ).rows,
      );

    const recorded = async (who: Caller) =>
      readRows(
        (
          await db.query(
            `SELECT d.action_id, d.trust_zone, d.write_class, d.decision, d.reason,
                    e.result, e.actor_id = $2::text AND e.actor_profile_id = $2::uuid
                      AND d.actor_profile_id = $2::uuid AS by_the_caller
               FROM public.eve_policy_decisions AS d
               FULL JOIN public.eve_audit_events AS e
                 ON e.tenant_id = d.tenant_id AND e.target = 'policy_action:' || d.action_id
              WHERE COALESCE(d.tenant_id, e.tenant_id) = $1::uuid ORDER BY d.action_id`,
            [who.tenant, who.user],
          )
        ).rows,
      );

    const review = {
      actionId: REVIEW,
      trustZone: "engineering",
      writeClass: "operational",
    };

    const allowed = { decision: "allow", reason: "operational_policy_allowed" };

    it("only the engineering zone acts without approval; the product, memory and unknown actions are denied, and each answer is recorded once as a decision and an audit event", () =>
      inTx(db, async () => {
        await openEveGovernance(db);
        const A = await side("A");

        const answers = [
          [REVIEW, "engineering", "operational", "allow", allowed.reason],
          [
            GIFT_WRITE,
            "product_admin",
            "business_data",
            "deny",
            "approval_required",
          ],
          [
            "product.internal_status.write",
            "product_admin",
            "operational",
            "deny",
            "approval_required",
          ],
          [
            "memory.advisory.write",
            "memory",
            "operational",
            "deny",
            "approval_required",
          ],
          [
            "zz.unlisted",
            "product_admin",
            "business_data",
            "deny",
            "unknown_action",
          ],
        ] as const;

        for (const [
          actionId,
          trustZone,
          writeClass,
          decision,
          reason,
        ] of answers) {
          await expect(approvalConsult(A, actionId)).resolves.toMatchObject({
            actionId,
            trustZone,
            writeClass,
            decision,
            reason,
          });
        }

        const rows = await recorded(A);

        expect(rows).toHaveLength(answers.length);

        for (const [
          action_id,
          trust_zone,
          write_class,
          decision,
          reason,
        ] of answers) {
          expect(rows).toContainEqual({
            action_id,
            trust_zone,
            write_class,
            decision,
            reason,
            result: decision === "allow" ? "succeeded" : "blocked",
            by_the_caller: true,
          });
        }

        await expect(spent(A)).resolves.toEqual([
          {
            budget: "expensive_feature:policy-tracer",
            requests: 1,
            usd_micros: 1000,
            input_tokens: 100,
            output_tokens: 50,
          },
        ]);
        await expect(
          approvalConsult(A, "engineering.dynamic_workflow.execute"),
        ).resolves.toEqual({
          refused: "eve_dynamic_action_requires_runtime_session",
        });
      }));

    it("a write to business data needs an unused, unexpired strict approval of that action, target and organization, and uses it up", () =>
      inTx(db, async () => {
        await openEveGovernance(db);
        const A = await side("A");
        const B = await side("B");

        const unusable: Record<string, string>[] = [
          { level: "zone" },
          { status: "pending" },
          { status: "denied" },
          { status: "used" },
          { used: "2026-01-01" },
          { lasts: "0" },
          { tenant: B.tenant },
          { target: "rule:other" },
          { action: "product.internal_status.write" },
        ];

        for (const more of unusable) {
          await expect(
            approvalConsult(A, GIFT_WRITE, await approve(A, more)),
            JSON.stringify(more),
          ).resolves.toMatchObject({
            decision: "deny",
            reason: "approval_required",
          });
        }

        await expect(spent(A)).resolves.toEqual([]);

        const valid = await approve(A);
        await expect(
          approvalConsult(A, GIFT_WRITE, valid),
        ).resolves.toMatchObject(allowed);
        await expect(
          db.query(
            "SELECT status, used_at IS NOT NULL AS stamped FROM public.eve_action_approvals WHERE id = $1",
            [valid],
          ),
        ).resolves.toHaveProperty("rows", [{ status: "used", stamped: true }]);
        await expect(
          approvalConsult(A, GIFT_WRITE, valid),
        ).resolves.toMatchObject({ reason: "approval_required" });
        await expect(spent(A)).resolves.toMatchObject([{ requests: 1 }]);

        await eveSwitch(db, "force_approval", true);
        await expect(
          approvalConsult(
            A,
            REVIEW,
            await approve(A, { action: REVIEW, level: "zone" }),
          ),
        ).resolves.toMatchObject(allowed);
      }));

    it("two calls at the same moment cannot both use one approval (committed fixture, removed after)", () =>
      withCommittedSide(async (A, first, other) => {
        const approval = await approve(A, {}, first);
        await first.query("BEGIN");
        await expect(
          approvalConsult(A, GIFT_WRITE, approval, first),
        ).resolves.toMatchObject(allowed);

        const second = committing(other, () =>
          approvalConsult(A, GIFT_WRITE, approval, other),
        );

        await expect(
          waitsOrSettles(
            keeper,
            second,
            await backendPid(other),
            await backendPid(first),
          ),
        ).resolves.toBe("waiting");
        await first.query("COMMIT");
        await expect(second).resolves.toMatchObject({
          decision: "deny",
          reason: "approval_required",
        });
        await expect(spent(A, first)).resolves.toMatchObject([{ requests: 1 }]);
      }));

    it.each([
      [
        "consult_eve_approval_budget_policy",
        "eve_policy_actor_tenant_mismatch",
      ],
      [
        "consult_eve_runtime_budget_for_session",
        "tenant_guard: the selected assignment is not a live assignment of the caller in this tenant",
      ],
    ] as const)(
      "%s refuses a person of another organization, and nothing is recorded or spent there",
      (door, refused) =>
        inTx(db, async () => {
          await openEveGovernance(db);
          const A = await side("A");
          const B = await side("B");

          const intruder = {
            ...A,
            tenant: B.tenant,
            session: await eveSession(db, { tenant: B.tenant, user: A.user }),
          };

          await expect(consult(door, intruder)).resolves.toEqual({ refused });
          await expect(recorded(B)).resolves.toEqual([]);
          await expect(spent(B)).resolves.toEqual([]);
          await expect(consult(door, B)).resolves.toMatchObject(allowed);
        }),
    );

    it.each(doors)(
      "%s refuses an action that is switched off and a zone that is set to deny",
      (door) =>
        inTx(db, async () => {
          await openEveGovernance(db);
          const A = await side("A");

          const zone = (mode: string) =>
            db.query(
              "UPDATE public.eve_approval_policies SET operational_mode = $1 WHERE trust_zone = 'engineering'",
              [mode],
            );

          await zone("deny");
          await expect(consult(door, A)).resolves.toEqual({
            ...review,
            decision: "deny",
            reason: "policy_denied",
          });

          await zone("allow");
          await db.query(
            "UPDATE public.eve_action_policy_catalog SET is_active = false WHERE action_id = $1",
            [REVIEW],
          );
          await expect(consult(door, A)).resolves.toMatchObject({
            decision: "deny",
            reason: "unknown_action",
          });
          await expect(spent(A)).resolves.toEqual([]);
        }),
    );

    it.each(doors)(
      "%s stops at the governance state before any budget is spent",
      (door) =>
        inTx(db, async () => {
          const A = await side("A");
          const blocked = { decision: "deny", reason: "governance_blocked" };

          for (const change of [
            "release_enabled = false",
            "policy_status = 'not_configured'",
          ]) {
            await openEveGovernance(db);
            await db.query(`UPDATE public.eve_governance_state SET ${change}`);
            await expect(consult(door, A), change).resolves.toEqual({
              ...review,
              ...blocked,
            });
          }

          for (const name of [
            "emergency_off",
            "all_automation",
            "production_writes",
            ...(door === "consult_eve_approval_budget_policy"
              ? []
              : ["active_runs"]),
          ]) {
            await openEveGovernance(db);
            await eveSwitch(db, name, true);
            await expect(consult(door, A), name).resolves.toEqual({
              ...review,
              ...blocked,
            });
          }

          await openEveGovernance(db);
          await eveSwitch(db, "force_approval", true);
          await expect(consult(door, A)).resolves.toMatchObject({
            reason: "approval_required",
          });
          await expect(spent(A)).resolves.toEqual([]);

          await openEveGovernance(db);
          await expect(consult(door, A)).resolves.toMatchObject(allowed);
        }),
    );

    it.each(
      doors.flatMap((door) =>
        COSTS.map(([resource, cost]) => [door, resource, cost] as const),
      ),
    )(
      "%s pauses when %s run out in this window, for that organization alone, and only its own live emergency override adds more",
      (door, resource, cost) =>
        inTx(db, async () => {
          await openEveGovernance(db);
          const A = await side("A");
          const B = await side("B");

          await db.query(
            `UPDATE public.eve_operational_budgets
                SET max_requests = 100, max_usd_micros = 1000000, max_input_tokens = 100000,
                    max_output_tokens = 100000`,
          );

          const budget = readRowId(
            (
              await db.query(
                `UPDATE public.eve_operational_budgets SET max_${resource} = $1
                  WHERE scope_id = 'policy-tracer' RETURNING id`,
                [cost * 2],
              )
            ).rows[0],
          );

          await db.query(
            `INSERT INTO public.eve_budget_usage_windows (tenant_id, budget_id, window_started_at, used_${resource})
             VALUES ($1, $2, now() - interval '30 days', $3)`,
            [A.tenant, budget, cost * 2],
          );

          const override = (who: Caller, age: string) =>
            db.query(
              `INSERT INTO public.eve_budget_emergency_overrides
                 (tenant_id, budget_id, additional_${resource}, reason, created_at, expires_at, created_by_profile_id)
               VALUES ($1, $2, $3, 'Incident', now() - $4::interval, now() - $4::interval + interval '1 hour', $5)`,
              [who.tenant, budget, cost, age, who.user],
            );

          const paused = { decision: "pause", reason: "budget_exhausted" };

          await expect(consult(door, A)).resolves.toMatchObject(allowed);
          await expect(consult(door, A)).resolves.toMatchObject(allowed);
          await override(B, "0");
          await override(A, "1 hour");
          await expect(consult(door, A)).resolves.toMatchObject(paused);
          await expect(spent(A)).resolves.toMatchObject([
            { requests: 2, [resource]: cost * 2 },
          ]);

          await override(A, "0");
          await expect(consult(door, A)).resolves.toMatchObject(allowed);
          await expect(consult(door, A)).resolves.toMatchObject(paused);
          await expect(consult(door, B)).resolves.toMatchObject(allowed);
          await expect(spent(B)).resolves.toMatchObject([{ requests: 1 }]);
        }),
    );

    it.each([
      "consult_eve_approval_budget_policy",
      "consult_eve_runtime_budget_for_session",
    ] as const)(
      "%s counts separate calls in one window, and the limit is free again when that window has passed (committed fixture, removed after)",
      (door) =>
        withCommittedSide(async (A, client) => {
          const call = () =>
            committing(client, () => consult(door, A, REVIEW, client));

          const { limit } = readRow(
            (
              await client.query(
                "SELECT max_requests::int AS limit FROM public.eve_operational_budgets WHERE scope_id = 'policy-tracer'",
              )
            ).rows[0],
          );

          await client.query(
            `SELECT pg_sleep(CASE WHEN rest < 10 THEN rest + 0.1 ELSE 0 END)
               FROM (SELECT window_seconds - extract(epoch FROM clock_timestamp())::numeric % window_seconds AS rest
                       FROM public.eve_operational_budgets WHERE scope_id = 'policy-tracer') AS current_window`,
          );

          for (let requests = 1; requests <= Number(limit); requests += 1) {
            await expect(call(), `call ${requests}`).resolves.toMatchObject(
              allowed,
            );
          }

          await expect(call()).resolves.toMatchObject({
            decision: "pause",
            reason: "budget_exhausted",
          });
          await expect(spent(A, client)).resolves.toMatchObject([
            { requests: limit },
          ]);

          await client.query(
            `UPDATE public.eve_budget_usage_windows AS u
                SET window_started_at = u.window_started_at - make_interval(secs => b.window_seconds)
               FROM public.eve_operational_budgets AS b
              WHERE b.id = u.budget_id AND u.tenant_id = $1`,
            [A.tenant],
          );
          await expect(call()).resolves.toMatchObject(allowed);
          await expect(spent(A, client)).resolves.toMatchObject([
            { requests: limit },
            { requests: 1 },
          ]);
        }),
    );

    it.each(doors)(
      "%s counts from the start of the window whose length its budget sets",
      (door) =>
        inTx(db, async () => {
          await openEveGovernance(db);
          const A = await side("A");

          for (const seconds of [3600, 4999]) {
            await db.query(
              "UPDATE public.eve_operational_budgets SET window_seconds = $1 WHERE scope_id = 'policy-tracer'",
              [seconds],
            );
            await expect(consult(door, A)).resolves.toMatchObject(allowed);
            await expect(
              db.query(
                `SELECT used_requests::int AS used FROM public.eve_budget_usage_windows
                  WHERE tenant_id = $1
                    AND window_started_at = to_timestamp(floor(extract(epoch FROM now()) / $2::int) * $2::int)`,
                [A.tenant, seconds],
              ),
              `${seconds} seconds`,
            ).resolves.toHaveProperty("rows", [{ used: 1 }]);
          }
        }),
    );

    it.each(doors)(
      "%s holds the governance row and the organization's usage row, so two consultations cannot spend the same budget",
      (door) =>
        inTx(db, async () => {
          const A = await side("A");
          await expect(consult(door, A)).resolves.toMatchObject({
            reason: "governance_blocked",
          });
          await expect(heldAgainst(GOVERNANCE_ROW)).resolves.toBe("55P03");

          await openEveGovernance(db);
          await db.query(
            "UPDATE public.eve_operational_budgets SET max_requests = 0 WHERE scope_id = 'policy-tracer'",
          );
          await expect(consult(door, A)).resolves.toMatchObject({
            reason: "budget_exhausted",
          });
          await expect(
            db.query(
              `SELECT xmax <> '0'::xid AS held, used_requests::int AS used
                 FROM public.eve_budget_usage_windows WHERE tenant_id = $1`,
              [A.tenant],
            ),
          ).resolves.toHaveProperty("rows", [{ held: true, used: 0 }]);
        }),
    );

    it.each(runtimeDoors)(
      "%s spends the budget of each action's own scope, and a switch stops only its own domain",
      (door) =>
        inTx(db, async () => {
          await openEveGovernance(db);
          const A = await side("A");

          const actions = [
            [
              "engineering.dynamic_workflow.execute",
              "dynamic_workflow:orchestration",
              "dynamic_workflows",
            ],
            [
              "engineering.subagent.delegate",
              "dynamic_workflow:specialist-delegation",
              "dynamic_workflows",
            ],
            [
              "engineering.monitor.collect",
              "expensive_feature:engineering-health-monitors",
              "active_runs",
            ],
            [
              "engineering.shared_context.resolve",
              "expensive_feature:shared-context-resolve",
              "production_writes",
            ],
            [
              "engineering.shared_context.write",
              "expensive_feature:shared-context-write",
              "production_writes",
            ],
          ] as const;

          for (const domain of ["dynamic_workflows", "production_writes"]) {
            await eveSwitch(db, domain, true);

            for (const [action, , own] of actions) {
              await expect(
                runtime[door](A, action),
                `${domain} off, ${action}`,
              ).resolves.toMatchObject(
                own === domain ? { reason: "governance_blocked" } : allowed,
              );
            }

            await eveSwitch(db, domain, false);
          }

          expect(
            (await spent(A)).map(({ budget, requests }) => [budget, requests]),
          ).toEqual(
            actions.map(([, budget, domain]) => [
              budget,
              domain === "active_runs" ? 2 : 1,
            ]),
          );
        }),
    );

    it.each(runtimeDoors)(
      "%s answers only for a session that belongs to the caller in that organization",
      (door) =>
        inTx(db, async () => {
          await openEveGovernance(db);
          const A = await side("A");
          const B = await side("B");
          const colleague = await verifiedOperator(db, A.tenant);
          const refused = { refused: "eve_runtime_session_identity_mismatch" };

          for (const session of [
            B.session,
            randomUUID(),
            await eveSession(db, colleague),
            await eveSession(db, { tenant: A.tenant }),
            await eveSession(db, { tenant: B.tenant, user: A.user }),
          ]) {
            await expect(
              runtime[door]({ ...A, session }, REVIEW),
            ).resolves.toEqual(refused);
          }

          await expect(recorded(A)).resolves.toEqual([]);
          await expect(runtime[door](A, REVIEW)).resolves.toMatchObject(
            allowed,
          );
        }),
    );

    it.each(runtimeDoors)(
      "%s denies what nobody classified, business data and a zone that needs approval, pauses without a budget, and records what it answered",
      (door) =>
        inTx(db, async () => {
          await openEveGovernance(db);
          const A = await side("A");
          await db.query(
            "UPDATE public.eve_action_policy_catalog SET budget_scope_id = 'gone' WHERE action_id = $1",
            [REVIEW],
          );
          await db.query(
            "UPDATE public.eve_action_policy_catalog SET is_active = false WHERE action_id = 'engineering.monitor.collect'",
          );

          const unclassified = {
            trustZone: "unclassified",
            writeClass: "unclassified",
            decision: "deny",
            reason: "unknown_action",
          };

          const answers = [
            { actionId: "engineering.monitor.collect", ...unclassified },
            { ...review, decision: "pause", reason: "budget_not_configured" },
            {
              actionId: "memory.advisory.write",
              trustZone: "memory",
              writeClass: "operational",
              decision: "deny",
              reason: "approval_required",
            },
            {
              actionId: GIFT_WRITE,
              trustZone: "product_admin",
              writeClass: "business_data",
              decision: "deny",
              reason: "policy_denied",
            },
            { actionId: "zz.unlisted", ...unclassified },
          ];

          for (const answer of answers) {
            await expect(runtime[door](A, answer.actionId)).resolves.toEqual(
              answer,
            );
          }

          await expect(recorded(A)).resolves.toEqual(
            answers.map((answer) => ({
              action_id: answer.actionId,
              trust_zone: answer.trustZone,
              write_class: answer.writeClass,
              decision: answer.decision,
              reason: answer.reason,
              result: "blocked",
              by_the_caller: true,
            })),
          );
          await expect(spent(A)).resolves.toEqual([]);
        }),
    );

    it("a service session's consultation is recorded to the service and that session, with no person", () =>
      inTx(db, async () => {
        await openEveGovernance(db);
        const tenant = await eveOrg(db, "service");
        const session = await eveSession(db, { tenant });

        await expect(
          runtime.consult_eve_runtime_budget_policy(
            { tenant, session, user: "eve-service" },
            "engineering.monitor.collect",
          ),
        ).resolves.toMatchObject(allowed);
        await expect(
          db.query(
            `SELECT d.actor_id, d.actor_profile_id, d.identity_mode, d.session_id,
                    e.actor_id AS audit_actor, e.identity_mode AS audit_mode, e.action, e.redaction_version
               FROM public.eve_policy_decisions AS d JOIN public.eve_audit_events AS e USING (tenant_id)
              WHERE d.tenant_id = $1`,
            [tenant],
          ),
        ).resolves.toHaveProperty("rows", [
          {
            actor_id: "eve-service",
            actor_profile_id: null,
            identity_mode: "service",
            session_id: session,
            audit_actor: "eve-service",
            audit_mode: "service",
            action: "dynamic_workflow.policy_consult",
            redaction_version: "eve-audit-v1",
          },
        ]);
      }));

    it("the database allows exactly the actions the server names, with the same rules and prices, each with a budget", async () => {
      const { rows } = await db.query(
        `SELECT action_id AS "actionId", trust_zone AS "trustZone", write_class AS "writeClass",
                governance_domain AS "domain", budget_scope_type AS "budgetScopeType",
                budget_scope_id AS "budgetScopeId", request_cost::int AS "requestCost",
                usd_micros_cost::int AS "usdMicrosCost", input_token_cost::int AS "inputTokenCost",
                output_token_cost::int AS "outputTokenCost",
                EXISTS (SELECT FROM public.eve_operational_budgets AS budget
                         WHERE budget.scope_type = action.budget_scope_type
                           AND budget.scope_id = action.budget_scope_id) AS "hasBudget"
           FROM public.eve_action_policy_catalog AS action
          WHERE is_active`,
      );

      expect(
        Object.fromEntries(
          readRows(rows).map((row) => [String(row.actionId), row]),
        ),
      ).toEqual(
        Object.fromEntries(
          Object.values(EVE_ACTION_CATALOG).map((action) => [
            action.actionId,
            { ...action, hasBudget: true },
          ]),
        ),
      );
    });

    it("eve_policy_decisions stores no zone or class outside the lists, and always an accountable actor", () =>
      inTx(db, async () => {
        const A = await side("A");

        const decide = (more: Record<string, string | null>) =>
          tableWrites(db).insert("eve_policy_decisions", {
            tenant_id: A.tenant,
            actor_profile_id: A.user,
            action_id: REVIEW,
            target_key: TARGET,
            trust_zone: "unclassified",
            write_class: "unclassified",
            decision: "deny",
            reason: "unknown_action",
            ...more,
          });

        await expect(decide({})).resolves.toBe("accepted 1");
        await expect(decide({ trust_zone: "anything" })).resolves.toBe(
          "23514 eve_policy_decisions_trust_zone_check",
        );
        await expect(decide({ write_class: "anything" })).resolves.toBe(
          "23514 eve_policy_decisions_write_class_check",
        );
        await expect(decide({ actor_profile_id: null })).resolves.toBe(
          "23514 eve_policy_decisions_verified_identity_check",
        );
      }));

    it("an emergency budget override stays within its limits and ends within 24 hours", () =>
      inTx(db, async () => {
        const A = await side("A");
        await tableWrites(db).create("eve_policy_permission_grants", {
          tenant_id: A.tenant,
          profile_id: A.user,
          permission: "budget.emergency_override",
          granted_by_profile_id: A.user,
        });

        const grant = async (
          amounts: Partial<typeof LIMITS>,
          lasts: string,
        ) => {
          const all = { ...NOTHING, ...amounts };

          const answer = await asCaller(
            db,
            A,
            `SELECT public.apply_eve_budget_emergency_override(gen_random_uuid(), 'expensive_feature',
                      'policy-tracer', $1, $2, $3, $4, now() + $5::interval, 'Incident') AS r`,
            [
              all.additional_requests,
              all.additional_usd_micros,
              all.additional_input_tokens,
              all.additional_output_tokens,
              lasts,
            ],
          );

          return answer.ok ? "accepted" : answer.message;
        };

        const refusal = "invalid_eve_budget_emergency_override";
        const some = { additional_requests: 1 };

        await expect(grant(LIMITS, "24 hours")).resolves.toBe("accepted");

        for (const [column, limit] of Object.entries(LIMITS)) {
          await expect(
            grant({ [column]: limit + 1 }, "1 hour"),
            column,
          ).resolves.toBe(refusal);
          await expect(
            grant({ ...LIMITS, [column]: -1 }, "1 hour"),
            column,
          ).resolves.toBe(refusal);
        }

        await expect(grant(some, "24 hours 1 second")).resolves.toBe(refusal);
        await expect(grant(some, "0")).resolves.toBe(refusal);
        await expect(grant({}, "1 hour")).resolves.toBe(refusal);
      }));
  },
);
