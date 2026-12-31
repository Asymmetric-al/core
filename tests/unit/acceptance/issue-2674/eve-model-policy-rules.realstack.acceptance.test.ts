import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { readRows, readText } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  caller,
  eveOrg,
  inTx,
  verifiedOperator,
} from "../issue-2681/eve-human-commands-harness";
import type { Caller } from "../issue-2681/eve-human-commands-harness";
import { attempt } from "../issue-2681/wp8a-p2r1a-harness";
import {
  GOVERNANCE_ROW,
  asService,
  eveSwitch,
  heldAgainst,
  tableWrites,
} from "./database-rules-harness";

const POLICY = { roles: { agent: {} }, subagentOverrides: { reviewer: {} } };
const HASH = "a".repeat(64);

const LIMITS = {
  additional_usd_micros: 100_000_000,
  additional_input_tokens: 2_000_000,
  additional_output_tokens: 2_000_000,
  additional_requests: 1000,
};

const NOTHING = {
  additional_usd_micros: 0,
  additional_input_tokens: 0,
  additional_output_tokens: 0,
  additional_requests: 0,
};

type Grant = Partial<typeof LIMITS> & {
  policy?: string;
  scope?: string;
  subject?: string;
  lasts?: string;
  reason?: string;
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "Eve's model policy changes only through its evaluated, versioned and audited steps, whichever migration last changed them (real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    function steps(who: Caller) {
      const call = async (sql: string, params: unknown[], audit: string) => {
        const answer = await attempt(
          db,
          `SELECT public.${sql}, $${params.length + 1}::uuid, $${params.length + 2}, $${params.length + 3}::uuid,
                  'admin', $${params.length + 4}::uuid, 'authenticated_admin', $${params.length + 2}) AS r`,
          [...params, audit, who.user, who.user, who.tenant],
        );

        return answer.ok
          ? z
              .union([z.string(), z.boolean(), z.null()])
              .parse(answer.rows[0]?.r)
          : answer.message;
      };

      const grantValues = (id: string, grant: Grant) => {
        const amounts = { ...NOTHING, ...grant };

        return [
          grant.policy ?? id,
          grant.scope ?? "role",
          grant.subject ?? "agent",
          amounts.additional_usd_micros,
          amounts.additional_input_tokens,
          amounts.additional_output_tokens,
          amounts.additional_requests,
          grant.lasts ?? "1 hour",
          grant.reason ?? "Incident",
        ];
      };

      return {
        draft: (audit: string = randomUUID(), hash = HASH) =>
          call(
            "create_eve_model_policy_draft($1::jsonb, $2",
            [JSON.stringify(POLICY), hash],
            audit,
          ),
        evaluate: (
          id: string,
          audit: string = randomUUID(),
          status = "passed",
          hash = HASH,
        ) =>
          call(
            "evaluate_eve_model_policy_draft($1::uuid, $2, $3, '{}'::jsonb",
            [id, hash, status],
            audit,
          ),
        activate: (
          id: string,
          expected: string | null,
          audit: string = randomUUID(),
        ) =>
          call(
            "activate_eve_model_policy($1::uuid, $2::uuid",
            [id, expected],
            audit,
          ),
        rollback: (expected: string, audit: string = randomUUID()) =>
          call("rollback_eve_model_policy($1::uuid", [expected], audit),
        apply_eve_model_budget_override: (
          id: string,
          grant: Grant,
          audit: string = randomUUID(),
        ) =>
          call(
            `apply_eve_model_budget_override($1::uuid, $2::uuid, $3, $4, $5::bigint, $6::bigint,
               $7::bigint, $8::bigint, now() + $9::interval, $10`,
            [randomUUID(), ...grantValues(id, grant)],
            audit,
          ),
        create_eve_model_budget_override: (
          id: string,
          grant: Grant,
          audit: string = randomUUID(),
        ) =>
          call(
            `create_eve_model_budget_override($1::uuid, $2, $3, $4::bigint, $5::bigint,
               $6::bigint, $7::bigint, now() + $8::interval, $9`,
            grantValues(id, grant),
            audit,
          ),
      };
    }

    async function world() {
      const who = await caller(db, await eveOrg(db, "model policy"), "admin");
      await db.query(
        "UPDATE public.eve_model_policies SET status = 'retired' WHERE status = 'active'",
      );

      return { who, ...steps(who) };
    }

    type Steps = Awaited<ReturnType<typeof world>>;

    async function activePolicy(policy: Steps, expected: string | null) {
      const id = readText(await policy.draft());
      await expect(policy.evaluate(id)).resolves.toBe(true);
      await expect(policy.activate(id, expected)).resolves.toBe(true);

      return id;
    }

    const state = async () =>
      readRows(
        (
          await db.query(
            `SELECT 'policy' AS kind, to_jsonb(p) AS row FROM public.eve_model_policies AS p
             UNION ALL SELECT 'override', to_jsonb(o) FROM public.eve_model_budget_overrides AS o
             UNION ALL SELECT 'governance', to_jsonb(g) FROM public.eve_governance_state AS g
             ORDER BY 1, 2`,
          )
        ).rows,
      );

    const audits = async (who: Caller) =>
      readRows(
        (
          await db.query(
            `SELECT id, actor_id, actor_profile_id, actor_role, initiator_type, initiator_id,
                    governance_state_version::int AS version, action, target, result,
                    change_summary::jsonb AS change, evidence_summary::jsonb AS evidence
               FROM public.eve_audit_events WHERE tenant_id = $1`,
            [who.tenant],
          )
        ).rows,
      );

    const policies = async (ids: string[]) =>
      readRows(
        (
          await db.query(
            `SELECT status, eval_status, previous_policy_id, activated_at IS NOT NULL AS activated
               FROM public.eve_model_policies WHERE id = ANY($1::uuid[]) ORDER BY version`,
            [ids],
          )
        ).rows,
      );

    const governance = async () =>
      readRows(
        (
          await db.query(
            `SELECT state_version::int AS version, policy_status, updated_by_profile_id AS by
               FROM public.eve_governance_state WHERE id = 'global'`,
          )
        ).rows,
      )[0];

    it.each([
      [
        "create_eve_model_policy_draft",
        "model_policy.draft",
        () => "model_policy:platform",
        (policy: Steps, _id: string, audit: string) => policy.draft(audit),
        null,
      ],
      [
        "evaluate_eve_model_policy_draft",
        "model_policy.evaluate",
        (id: string) => `model_policy:${id}`,
        (policy: Steps, id: string, audit: string) =>
          policy.evaluate(id, audit),
        false,
      ],
      [
        "activate_eve_model_policy",
        "model_policy.activate",
        (id: string) => `model_policy:${id}`,
        (policy: Steps, id: string, audit: string) =>
          policy.activate(id, id, audit),
        false,
      ],
      [
        "rollback_eve_model_policy",
        "model_policy.rollback",
        (id: string) => `model_policy:${id}`,
        (policy: Steps, id: string, audit: string) =>
          policy.rollback(id, audit),
        false,
      ],
      ...(
        [
          "apply_eve_model_budget_override",
          "create_eve_model_budget_override",
        ] as const
      ).map(
        (name) =>
          [
            name,
            "model_policy.budget_override",
            () => "role:agent",
            (policy: Steps, id: string, audit: string) =>
              policy[name](id, { additional_requests: 1 }, audit),
            null,
          ] as const,
      ),
    ] as const)(
      "%s changes nothing and records one blocked event while emergency off, all automation off or model policy changes off is on",
      (_name, action, target, run, answer) =>
        inTx(db, async () => {
          const policy = await world();

          const id = await activePolicy(
            policy,
            await activePolicy(policy, null),
          );

          for (const name of [
            "emergency_off",
            "all_automation",
            "model_policy_changes",
          ]) {
            await eveSwitch(db, name, true);
            const before = await state();
            const version = (await governance())?.version;

            const switches = readRows(
              (
                await db.query(
                  "SELECT kill_switch_state AS state FROM public.eve_governance_state",
                )
              ).rows,
            )[0]?.state;

            const audit = randomUUID();

            await expect(run(policy, id, audit), name).resolves.toBe(answer);
            await expect(state(), name).resolves.toEqual(before);

            const recorded = await audits(policy.who);

            expect(
              recorded.filter((event) => event.result === "blocked"),
              name,
            ).toEqual([
              {
                id: audit,
                actor_id: policy.who.user,
                actor_profile_id: policy.who.user,
                actor_role: "admin",
                initiator_type: "authenticated_admin",
                initiator_id: policy.who.user,
                version,
                action,
                target: target(id),
                result: "blocked",
                change: {
                  policyMutationApplied: false,
                  overrideMutationApplied: false,
                  governanceMutationApplied: false,
                },
                evidence: {
                  governanceStateVersion: version,
                  emergencyOff: name === "emergency_off",
                  killSwitchState: switches,
                  stateUnchanged: true,
                },
              },
            ]);
            await db.query(
              "DELETE FROM public.eve_audit_events WHERE id = $1",
              [audit],
            );
            await eveSwitch(db, name, false);
          }
        }),
    );

    it("activation retires the policy it replaces, a rollback restores it, and each raises the governance version by one and is audited", () =>
      inTx(db, async () => {
        const policy = await world();
        const first = await activePolicy(policy, null);
        const second = await activePolicy(policy, first);

        const passed = { eval_status: "passed", activated: true };

        await expect(policies([first, second])).resolves.toEqual([
          { ...passed, status: "retired", previous_policy_id: null },
          { ...passed, status: "active", previous_policy_id: first },
        ]);

        const before = await governance();
        const audit = randomUUID();

        const [toVersion, fromVersion] = readRows(
          (
            await db.query(
              "SELECT version::int FROM public.eve_model_policies WHERE id = ANY($1::uuid[]) ORDER BY version",
              [[first, second]],
            )
          ).rows,
        ).map((row) => row.version);

        await expect(policy.rollback(second, audit)).resolves.toBe(true);
        await expect(policies([first, second])).resolves.toEqual([
          { ...passed, status: "active", previous_policy_id: null },
          { ...passed, status: "rolled_back", previous_policy_id: first },
        ]);

        const version = Number(before?.version) + 1;

        await expect(governance()).resolves.toEqual({
          version,
          policy_status: "ready",
          by: policy.who.user,
        });

        const recorded = await audits(policy.who);

        expect(
          recorded
            .map((event) => `${String(event.action)} ${String(event.result)}`)
            .sort(),
        ).toEqual(
          [
            "model_policy.activate succeeded",
            "model_policy.activate succeeded",
            "model_policy.draft succeeded",
            "model_policy.draft succeeded",
            "model_policy.evaluate succeeded",
            "model_policy.evaluate succeeded",
            "model_policy.rollback succeeded",
          ].sort(),
        );
        expect(recorded.find((event) => event.id === audit)).toMatchObject({
          actor_profile_id: policy.who.user,
          version,
          target: `model_policy:${second}`,
          change: { activePolicyId: first, rolledBackPolicyId: second },
          evidence: { fromVersion, toVersion },
        });
      }));

    it("a step on a missing, stale or unproven policy is refused and changes nothing", () =>
      inTx(db, async () => {
        const policy = await world();
        const first = await activePolicy(policy, null);
        const draft = readText(await policy.draft());
        const failed = readText(await policy.draft());
        await expect(
          policy.evaluate(failed, randomUUID(), "failed"),
        ).resolves.toBe(true);
        const ready = readText(await policy.draft());
        await expect(policy.evaluate(ready)).resolves.toBe(true);

        const refusals = [
          [
            () => policy.draft(randomUUID(), "not a hash"),
            "invalid_eve_model_policy_draft",
          ],
          [
            () => policy.evaluate(draft, randomUUID(), "ready"),
            "invalid_eve_model_policy_evaluation",
          ],
          [
            () =>
              policy.evaluate(draft, randomUUID(), "passed", "b".repeat(64)),
            "stale_eve_model_policy_evaluation",
          ],
          [() => policy.evaluate(first), "stale_eve_model_policy_evaluation"],
          [() => policy.evaluate(randomUUID()), "missing_eve_model_policy"],
          [() => policy.activate(ready, null), "stale_eve_active_model_policy"],
          [
            () => policy.activate(ready, draft),
            "stale_eve_active_model_policy",
          ],
          [
            () => policy.activate(randomUUID(), first),
            "missing_eve_model_policy",
          ],
          [
            () => policy.activate(draft, first),
            "eve_model_policy_eval_required",
          ],
          [
            () => policy.activate(failed, first),
            "eve_model_policy_eval_required",
          ],
          [() => policy.rollback(ready), "stale_eve_active_model_policy"],
          [
            () => policy.rollback(first),
            "missing_eve_model_policy_rollback_target",
          ],
        ] as const;

        const before = await state();
        const recorded = (await audits(policy.who)).length;

        for (const [run, message] of refusals) {
          await expect(run(), run.toString()).resolves.toBe(message);
        }

        await expect(state()).resolves.toEqual(before);
        await expect(audits(policy.who)).resolves.toHaveLength(recorded);

        await expect(policy.activate(ready, first)).resolves.toBe(true);
        await db.query(
          "UPDATE public.eve_model_policies SET eval_status = 'failed' WHERE id = $1",
          [first],
        );
        await expect(policy.rollback(ready)).resolves.toBe(
          "eve_model_policy_eval_required",
        );
      }));

    async function organizationPolicies(who: Caller) {
      const owner = await eveOrg(db, "policy owner");

      const add = async (status: string, version: number) =>
        readText(
          readRows(
            (
              await db.query(
                `INSERT INTO public.eve_model_policies
                   (scope_type, tenant_id, version, status, policy, policy_hash, eval_status, created_by_profile_id)
                 VALUES ('tenant', $1, $2, $3, $4::jsonb, $5, $6, $7) RETURNING id`,
                [
                  owner,
                  version,
                  status,
                  JSON.stringify(POLICY),
                  HASH,
                  status === "draft" ? "not_evaluated" : "passed",
                  who.user,
                ],
              )
            ).rows,
          )[0]?.id,
        );

      return {
        draft: await add("draft", 1),
        evaluated: await add("evaluated", 2),
        active: await add("active", 3),
      };
    }

    it("evaluate, activate and both budget overrides act on platform policies only", () =>
      inTx(db, async () => {
        const policy = await world();
        const first = await activePolicy(policy, null);
        const other = await organizationPolicies(policy.who);
        const some = { additional_requests: 1 };
        const before = await state();
        const recorded = (await audits(policy.who)).length;

        const answers = {
          evaluateDraft: await policy.evaluate(other.draft),
          evaluateAgain: await policy.evaluate(other.evaluated),
          activate: await policy.activate(other.evaluated, first),
          applyOverride: await policy.apply_eve_model_budget_override(
            other.active,
            some,
          ),
          createOverride: await policy.create_eve_model_budget_override(
            other.active,
            some,
          ),
        };

        expect(answers).toEqual({
          evaluateDraft: "missing_eve_model_policy",
          evaluateAgain: "missing_eve_model_policy",
          activate: "missing_eve_model_policy",
          applyOverride: "missing_eve_model_policy",
          createOverride: "missing_eve_model_policy",
        });
        await expect(state()).resolves.toEqual(before);
        await expect(audits(policy.who)).resolves.toHaveLength(recorded);
      }));

    it("a signed-in operator's evaluate, activate and budget override act on platform policies only", () =>
      inTx(db, async () => {
        const policy = await world();
        const first = await activePolicy(policy, null);
        const operator = await verifiedOperator(db, policy.who.tenant);
        await tableWrites(db).create("eve_ai_settings_grants", {
          tenant_id: operator.tenant,
          profile_id: operator.user,
          permission: "ai.settings.manage",
        });
        const other = await organizationPolicies(policy.who);
        const before = await state();

        const answer = async (command: string, id: string) => {
          const { ok, message } = await asCaller(
            db,
            operator,
            `SELECT public.${command}`,
            [operator.tenant, id],
          );

          return ok ? "accepted" : message;
        };

        const commands = {
          evaluate: [
            `evaluate_eve_model_policy_draft_for_session($1::uuid, $2::uuid, '${HASH}', 'passed',
               '{"status":"passed","checks":[]}'::jsonb, gen_random_uuid())`,
            other.draft,
          ],
          activate: [
            `activate_eve_model_policy_for_session($1::uuid, $2::uuid, '${first}'::uuid, gen_random_uuid())`,
            other.evaluated,
          ],
          budgetOverride: [
            `apply_eve_model_budget_override_for_session($1::uuid, gen_random_uuid(), $2::uuid, 'role', 'agent',
               0, 0, 0, 1, now() + interval '1 hour', 'Incident', gen_random_uuid())`,
            other.active,
          ],
        } as const;

        for (const [name, [command, id]] of Object.entries(commands)) {
          await expect(answer(command, id), name).resolves.toBe(
            "missing_eve_model_policy",
          );
          await expect(answer(command, randomUUID()), name).resolves.toBe(
            "missing_eve_model_policy",
          );
        }

        await expect(state()).resolves.toEqual(before);
        await expect(answer(commands.budgetOverride[0], first)).resolves.toBe(
          "accepted",
        );

        const saved = await db.query(
          `SELECT scope_type, scope_id, additional_requests::int AS requests, reason, created_by_profile_id
             FROM public.eve_model_budget_overrides WHERE policy_id = $1`,
          [first],
        );

        expect(saved.rows).toEqual([
          {
            scope_type: "role",
            scope_id: "agent",
            requests: 1,
            reason: "Incident",
            created_by_profile_id: operator.user,
          },
        ]);
      }));

    it.each([
      "apply_eve_model_budget_override",
      "create_eve_model_budget_override",
    ] as const)(
      "%s gives a role or subagent of the active policy more within the documented limits for at most 24 hours",
      (name) =>
        inTx(db, async () => {
          const policy = await world();
          const id = await activePolicy(policy, null);
          const draft = readText(await policy.draft());
          const audit = randomUUID();

          const overrides = async () =>
            readRows(
              (
                await db.query(
                  `SELECT id, policy_id, scope_type, scope_id, additional_usd_micros::int,
                          additional_input_tokens::int, additional_output_tokens::int,
                          additional_requests::int, reason, created_by_profile_id,
                          expires_at = now() + interval '24 hours' AS lasts_a_day
                     FROM public.eve_model_budget_overrides
                    WHERE created_by_profile_id = $1`,
                  [policy.who.user],
                )
              ).rows,
            );

          const granted = await policy[name](
            id,
            { ...LIMITS, lasts: "24 hours" },
            audit,
          );

          const row = {
            ...LIMITS,
            id: granted,
            policy_id: id,
            scope_type: "role",
            scope_id: "agent",
            reason: "Incident",
            created_by_profile_id: policy.who.user,
            lasts_a_day: true,
          };

          await expect(overrides()).resolves.toEqual([row]);
          expect(
            (await audits(policy.who)).find((event) => event.id === audit),
          ).toMatchObject({
            action: "model_policy.budget_override",
            target: "role:agent",
            result: "succeeded",
            change: { overrideId: granted },
          });

          const some = { additional_requests: 1 };

          const over = Object.entries(LIMITS).map(
            ([column, limit]): [Grant, string] => [
              { [column]: limit + 1 },
              "eve_model_budget_override_limit_exceeded",
            ],
          );

          const refusals: [Grant, string][] = [
            ...over,
            [
              { ...some, lasts: "24 hours 1 second" },
              "eve_model_budget_override_limit_exceeded",
            ],
            [{ ...some, lasts: "0" }, "invalid_eve_model_budget_override"],
            [{ ...some, reason: "" }, "invalid_eve_model_budget_override"],
            [{}, "invalid_eve_model_budget_override"],
            [
              { ...some, additional_usd_micros: -1 },
              "invalid_eve_model_budget_override",
            ],
            [
              { ...some, subject: "reviewer" },
              "invalid_eve_model_budget_override_scope",
            ],
            [
              { ...some, scope: "subagent" },
              "invalid_eve_model_budget_override_scope",
            ],
            [
              { ...some, scope: "tenant" },
              "invalid_eve_model_budget_override_scope",
            ],
            [{ ...some, policy: draft }, "missing_eve_model_policy"],
          ];

          for (const [grant, message] of refusals) {
            await expect(
              policy[name](id, grant),
              JSON.stringify(grant),
            ).resolves.toBe(message);
          }

          await expect(overrides()).resolves.toEqual([row]);
          await expect(
            policy[name](id, {
              ...some,
              scope: "subagent",
              subject: "reviewer",
            }),
          ).resolves.toMatch(/^[0-9a-f-]{36}$/);
        }),
    );

    it("a model policy step holds the governance row until it ends, and is refused when that row is missing", () =>
      inTx(db, async () => {
        const policy = await world();
        await expect(policy.draft()).resolves.toMatch(/^[0-9a-f-]{36}$/);
        await expect(heldAgainst(GOVERNANCE_ROW)).resolves.toBe("55P03");

        await db.query("DELETE FROM public.eve_governance_state");
        await expect(policy.draft()).resolves.toBe(
          "missing_eve_governance_state",
        );
      }));

    it("the service role reads model policies and cannot write tables or call legacy model-policy functions directly, and an AI settings grant names one permission", () =>
      inTx(db, async () => {
        const { who, draft } = await world();
        const id = readText(await draft());

        for (const sql of [
          "UPDATE public.eve_model_policies SET status = 'active' WHERE id = $1",
          "DELETE FROM public.eve_model_policies WHERE id = $1",
          `INSERT INTO public.eve_model_policies (version, policy, policy_hash, created_by_profile_id)
           SELECT version + 1, policy, policy_hash, created_by_profile_id
             FROM public.eve_model_policies WHERE id = $1`,
          "INSERT INTO public.eve_model_budget_overrides (policy_id) VALUES ($1)",
          "UPDATE public.eve_model_budget_overrides SET additional_requests = 1 WHERE policy_id = $1",
          "DELETE FROM public.eve_model_budget_overrides WHERE policy_id = $1",
        ]) {
          await expect(asService(db, sql, [id]), sql).resolves.toMatchObject({
            code: "42501",
          });
        }

        await expect(
          asService(
            db,
            `SELECT public.create_eve_model_policy_draft($1::jsonb, $2, $3::uuid, $4, $5::uuid, 'admin', $6::uuid, 'authenticated_admin', $4)`,
            [
              JSON.stringify(POLICY),
              HASH,
              randomUUID(),
              who.user,
              who.user,
              who.tenant,
            ],
          ),
        ).resolves.toMatchObject({ code: "42501" });

        await expect(
          tableWrites(db).insert("eve_ai_settings_grants", {
            tenant_id: who.tenant,
            profile_id: who.user,
            permission: "ai.settings.read",
          }),
        ).resolves.toBe("23514 eve_ai_settings_grants_permission_check");
      }));
  },
);
