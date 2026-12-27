import type { Tables } from "@asym/database/types";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { hashEveLaunchManifest } from "../../../../packages/api/src/eve/launch-readiness/manifest-hash";
import {
  EVE_LAUNCH_COMPOSITION_CHECK_IDS,
  EVE_LAUNCH_REVERSAL_CHECK_IDS,
  EVE_LAUNCH_RUNBOOKS,
  EVE_LAUNCH_RUNBOOK_IDS,
  EVE_LAUNCH_SLICE_IDS,
} from "../../../../packages/api/src/eve/launch-readiness/types";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  caller,
  eveOrg,
  humanContext,
  inTx,
  onOperatorList,
} from "../issue-2681/eve-human-commands-harness";
import type { Answer, Caller } from "../issue-2681/eve-human-commands-harness";
import {
  callableEveReach,
  eveCommands,
  eveWorld,
  rowsWritten,
  tryAs,
  viewsOverEve,
} from "./eve-callers";
import {
  readColumn,
  readInteger,
  readRequiredRow,
  readRow,
  readRowId,
} from "../../../fixtures/pg-results";

type Aal = "aal1" | "aal2";

type Target = { stateVersion: number; policyVersion: number };

const PLATFORM_WIDE_COMMANDS = [
  "platform.eve_history",
  "platform.eve_retention_claim_artifact",
  "platform.eve_retention_expire_audit_event",
  "platform.eve_retention_expire_manifest",
  "platform.eve_retention_expire_notification",
  "platform.eve_retention_expire_run_summary",
  "platform.eve_retention_expire_unowned",
  "platform.eve_retention_finalize_artifact",
  "platform.eve_retention_list_expired_artifacts",
  "platform.eve_retention_list_expired_manifests",
  "platform.eve_retention_list_expired_notifications",
  "platform.eve_retention_list_expired_records",
  "platform.eve_retention_release_artifact",
]
  .flatMap((name) => [name, name.replace("platform.", "public.platform_")])
  .sort();

const OPERATOR_REFUSAL = /^platform: /;
const REVISION = "b".repeat(40);
const POLICY_HASH = "d".repeat(64);
const EVAL_REVISION = "c".repeat(64);
const MIGRATION = "20270122010000_eve_launch_commands";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2910: Eve's commands, reads and rows answer only a verified platform operator on an aal2 session (ADR-0241:23-24; real stack, every test rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function world() {
      const A = await eveOrg(db, "Operator only A");
      const B = await eveOrg(db, "Operator only B");
      const adminA = await caller(db, A, "admin");
      const opA = await caller(db, A, "admin");
      await onOperatorList(db, opA);
      const opB = await caller(db, B, "admin");
      await onOperatorList(db, opB);

      return { A, B, adminA, opA, opB };
    }

    async function as(
      who: Caller,
      aal: Aal,
      sql: string,
      params: unknown[] = [],
    ): Promise<Answer> {
      const ctx = await humanContext(db, who);

      const claims = JSON.stringify({
        ...readRow(JSON.parse(ctx.claims)),
        aal,
      });

      await db.query(
        `SELECT set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true),
                set_config('app.current_tenant_id', '', true)`,
        [claims, ctx.headers],
      );
      await db.query("SET LOCAL ROLE authenticated");
      const answer = await attempt(db, sql, params);
      await db.query("RESET ROLE");
      await db.query(
        "SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true)",
      );

      return answer;
    }

    const NOT_AN_OPERATOR = [
      ["a tenant administrator who is not an operator, aal1", "aal1"],
      ["a tenant administrator who is not an operator, aal2", "aal2"],
    ] as const;

    async function governance() {
      const result = await db.query<{ row: Tables<"eve_governance_state"> }>(
        "SELECT to_jsonb(g) AS row FROM public.eve_governance_state AS g WHERE g.id = 'global'",
      );

      return readRequiredRow(result.rows[0]).row;
    }

    async function eveState() {
      const tables = (
        await db.query<{ name: string }>(
          `SELECT c.relname AS name
             FROM pg_catalog.pg_class AS c
             JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname ~ '^eve_'
            ORDER BY 1`,
        )
      ).rows.map((r) => r.name);

      const state: Record<string, string> = {};

      for (const table of tables) {
        state[table] = readRequiredRow(
          (
            await db.query<{ h: string }>(
              `SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM public.${table} AS x`,
            )
          ).rows[0],
        ).h;
      }

      return state;
    }

    function launchTarget(target: Target) {
      return {
        deploymentId: "dpl-eve-operator-only",
        environment: "production" as const,
        evalConfigRevision: EVAL_REVISION,
        governanceStateVersion: target.stateVersion,
        migrationVersion: MIGRATION,
        modelPolicyRevision: POLICY_HASH,
        policyVersion: target.policyVersion,
        revision: REVISION,
      };
    }

    function manifestDocument(target: Target) {
      const now = Date.now();
      const launch = launchTarget(target);

      const proof = (reference: string) => ({
        digest: "e".repeat(64),
        expiresAt: new Date(now + 3_600_000).toISOString(),
        kind: "test_report" as const,
        observedAt: new Date(now - 120_000).toISOString(),
        reference,
        result: "passed" as const,
        summary: "Passed on the launch target.",
        target: launch,
      });

      return {
        composition: EVE_LAUNCH_COMPOSITION_CHECK_IDS.map((checkId) => ({
          checkId,
          evidence: proof(`composition/${checkId}`),
        })),
        expiresAt: new Date(now + 3_600_000).toISOString(),
        generatedAt: new Date(now - 60_000).toISOString(),
        observations: ["Operator-only fixture."],
        reversal: EVE_LAUNCH_REVERSAL_CHECK_IDS.map((checkId) => ({
          checkId,
          evidence: proof(`reversal/${checkId}`),
        })),
        runbooks: EVE_LAUNCH_RUNBOOK_IDS.map((runbookId) => ({
          evidence: proof(`runbook/${runbookId}`),
          owner: "Eve operations",
          path: EVE_LAUNCH_RUNBOOKS[runbookId],
          runbookId,
        })),
        schemaVersion: "eve-launch-manifest-v1" as const,
        slices: EVE_LAUNCH_SLICE_IDS.map((sliceId) => ({
          acceptanceEvidence: proof(`slice/${sliceId}/acceptance`),
          implementationRevision: REVISION,
          operationalEvidence: proof(`slice/${sliceId}/operational`),
          responsibleReviewer: "Eve release reviewer",
          runbookId: "activation" as const,
          sliceId,
          status: "implemented" as const,
        })),
        target: launch,
      };
    }

    async function createManifest(who: Caller, aal: Aal) {
      const doc = manifestDocument({
        stateVersion: (await governance()).state_version,
        policyVersion: 1,
      });

      const id = randomUUID();

      return {
        id,
        answer: await as(
          who,
          aal,
          "SELECT public.create_eve_launch_manifest($1::uuid, $2::jsonb, $3) AS r",
          [id, JSON.stringify(doc), hashEveLaunchManifest(doc)],
        ),
      };
    }

    const emergencyOff = async (who: Caller, aal: Aal) =>
      await as(
        who,
        aal,
        "SELECT public.engage_eve_emergency_off($1::bigint, 'Incident drill') AS r",
        [(await governance()).state_version],
      );

    const budgetGrant = (who: Caller, aal: Aal, id: string) =>
      as(
        who,
        aal,
        `SELECT public.apply_eve_budget_emergency_override($1::uuid, 'expensive_feature',
           'policy-tracer', 1, 0, 0, 0, $2::timestamptz, 'One-hour emergency allowance.') AS r`,
        [id, new Date(Date.now() + 60 * 60 * 1000).toISOString()],
      );

    const permitBudget = (tenant: string, who: Caller) =>
      db.query(
        "INSERT INTO public.eve_policy_permission_grants (tenant_id, profile_id, granted_by_profile_id, permission) VALUES ($1, $2, $2, 'budget.emergency_override')",
        [tenant, who.user],
      );

    async function auditRow(tenant: string, profile: string) {
      return readRowId(
        (
          await db.query(
            `INSERT INTO public.eve_audit_events (
             tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
             initiator_type, initiator_id, policy_id, policy_status, action, target,
             result, model_role, evidence_summary, change_summary, decision_summary,
             debug_metadata, redaction_version)
           VALUES ($1, $2::uuid::text, $2::uuid, 'admin', 'admin', 'authenticated_admin', $2::uuid::text,
             'eve-final-launch-v1', 'ready', 'launch.manifest_created', 'launch-target:fixture',
             'succeeded', 'not_used', '{}', '{}', 'Fixture row.', '{}', 'eve-audit-v1')
           RETURNING id`,
            [tenant, profile],
          )
        ).rows[0],
      );
    }

    const refusedByTheOperatorCheck = (answer: Answer) => {
      expect(answer.ok, JSON.stringify(answer)).toBe(false);
      expect(answer.code).toBe("42501");
      expect(answer.message).toMatch(OPERATOR_REFUSAL);
    };

    it("no live assignment holds eve.manage: the tenant-administration grant no longer carries it (ADR-0241:24)", () =>
      inTx(db, async () => {
        const { adminA } = await world();

        const held = readRequiredRow(
          (
            await db.query<{ caps: string[] }>(
              "SELECT authz.assignment_capabilities($1::uuid) AS caps",
              [adminA.assignment],
            )
          ).rows[0],
        ).caps;

        expect(held).toContain("people.manage_members");
        expect(held).not.toContain("eve.manage");
      }));

    describe("every Eve command and read a request can call, from the catalog", () => {
      it("the sweep finds the release switches, the governance reads the ADR names, and the operator's own commands", async () => {
        const names = (await eveCommands(db)).map(({ name }) => name);
        expect(names).toEqual(
          expect.arrayContaining([
            "tenant_guard.engage_eve_emergency_off",
            "tenant_guard.create_eve_launch_manifest",
            "tenant_guard.apply_eve_budget_emergency_override",
            "tenant_guard.read_eve_governance_snapshot_for_session",
            "tenant_guard.read_eve_model_policy_catalog",
            "tenant_guard.read_eve_model_policy_versions",
            "tenant_guard.record_eve_governance_decision_for_session",
            "public.engage_eve_emergency_off",
            "public.set_eve_notification_recipient",
            "public.set_eve_kill_switch_for_operator",
            "public.platform_eve_history",
            "platform.set_eve_kill_switch",
            "platform.eve_history",
          ]),
        );
      });

      it("every function a request can call that reaches an Eve row or command carries Eve's name, so the sweep tries it", async () => {
        const reach = await callableEveReach(db);

        expect(
          reach.filter(({ named }) => !named).map(({ name }) => name),
        ).toEqual([]);
        expect([...new Set(reach.map(({ name }) => name))].sort()).toEqual(
          [...new Set((await eveCommands(db)).map(({ name }) => name))].sort(),
        );
      });

      it("no request role holds a grant on a view that reads an Eve row under a name of its own", async () => {
        const views = await viewsOverEve(db);

        expect(views.map(({ name }) => name)).toContain(
          "tenant_guard.mail_gateway_anchors",
        );
        expect(
          views.filter(({ open }) => open).map(({ name }) => name),
        ).toEqual([]);
      });

      it("refuses everyone who is not a verified operator on every one (42501), and writes no row anywhere", () =>
        inTx(db, async () => {
          const { refused, tenant } = await eveWorld(db);
          const commands = await eveCommands(db);
          const before = await rowsWritten(db);

          for (const who of refused) {
            const denied =
              who.role === "anon" ? /^permission denied for / : /^platform: /;

            const admitted = [];

            for (const command of commands) {
              const { ok, code, message } = await tryAs(
                db,
                who,
                command.call,
                command.params(tenant),
              );

              if (ok || code !== "42501" || !denied.test(message ?? "")) {
                admitted.push({ command: command.name, ok, code, message });
              }
            }

            expect(admitted, who.name).toEqual([]);
          }

          await expect(rowsWritten(db)).resolves.toEqual(before);
        }));

      it("refuses an operator with no assignment on every one except the pinned platform-wide commands, which ask only for the operator list and a second factor; with no record named, none writes a row", () =>
        inTx(db, async () => {
          const { unassigned, tenant } = await eveWorld(db);
          const before = await rowsWritten(db);
          const unrefused = [];

          for (const command of await eveCommands(db)) {
            const { code, message } = await tryAs(
              db,
              unassigned,
              command.call,
              command.params(tenant),
            );

            if (
              code !== "42501" ||
              !/^(?:eve|platform|tenant_guard): /.test(message ?? "")
            ) {
              unrefused.push(command.name);
            }
          }

          expect(unrefused).toEqual(PLATFORM_WIDE_COMMANDS);
          await expect(rowsWritten(db)).resolves.toEqual(before);
        }));

      it("admits an assigned aal2 operator to every one: no answer comes from an access check or a missing grant", () =>
        inTx(db, async () => {
          const { admitted, tenant } = await eveWorld(db);
          const refusals = [];

          for (const command of await eveCommands(db)) {
            const { code, message } = await tryAs(
              db,
              admitted,
              command.call,
              command.params(tenant),
            );

            if (
              code === "42501" &&
              /^(?:eve|platform|tenant_guard): |^Staff verification required|permission denied/i.test(
                message ?? "",
              )
            ) {
              refusals.push({ command: command.name, message });
            }
          }

          expect(refusals).toEqual([]);
        }));
    });

    describe("the release switches and the budget grant (ADR-0241:23-24)", () => {
      it.each(NOT_AN_OPERATOR)(
        "emergency off refuses %s, and governance is unchanged",
        (_label, aal) =>
          inTx(db, async () => {
            const { adminA } = await world();
            const before = await governance();
            refusedByTheOperatorCheck(await emergencyOff(adminA, aal));
            await expect(governance()).resolves.toEqual(before);
          }),
      );

      it("an aal2 operator engages emergency off", () =>
        inTx(db, async () => {
          const { opA } = await world();
          const answer = await emergencyOff(opA, "aal2");
          expect(answer.ok, answer.message).toBe(true);
          await expect(governance()).resolves.toMatchObject({
            emergency_off: true,
            release_enabled: false,
          });
        }));

      it.each(NOT_AN_OPERATOR)(
        "manifest creation refuses %s, and no manifest is stored",
        (_label, aal) =>
          inTx(db, async () => {
            const { A, adminA } = await world();
            const before = await eveState();
            const { answer } = await createManifest(adminA, aal);
            refusedByTheOperatorCheck(answer);
            await expect(eveState()).resolves.toEqual(before);
            expect(
              readInteger(
                readColumn(
                  (
                    await db.query(
                      "SELECT count(*)::int AS n FROM public.eve_launch_manifests WHERE tenant_id = $1",
                      [A],
                    )
                  ).rows[0],
                  "n",
                ),
              ),
            ).toBe(0);
          }),
      );

      it("an aal2 operator stores a manifest in the organization", () =>
        inTx(db, async () => {
          const { A, opA } = await world();
          const { id, answer } = await createManifest(opA, "aal2");
          expect(answer.ok, answer.message).toBe(true);
          expect(
            (
              await db.query(
                "SELECT tenant_id, created_by_profile_id FROM public.eve_launch_manifests WHERE id = $1",
                [id],
              )
            ).rows,
          ).toEqual([{ tenant_id: A, created_by_profile_id: opA.user }]);
        }));

      it.each(NOT_AN_OPERATOR)(
        "the budget emergency grant refuses %s even with the budget permission, and nothing is written",
        (_label, aal) =>
          inTx(db, async () => {
            const { A, adminA } = await world();
            await permitBudget(A, adminA);
            const before = await eveState();
            refusedByTheOperatorCheck(
              await budgetGrant(adminA, aal, randomUUID()),
            );
            await expect(eveState()).resolves.toEqual(before);
          }),
      );

      it("a permitted aal2 operator applies the budget emergency grant", () =>
        inTx(db, async () => {
          const { A, opA } = await world();
          await permitBudget(A, opA);
          const id = randomUUID();
          const answer = await budgetGrant(opA, "aal2", id);
          expect(answer.ok, answer.message).toBe(true);
          expect(
            (
              await db.query(
                "SELECT tenant_id FROM public.eve_budget_emergency_overrides WHERE id = $1",
                [id],
              )
            ).rows,
          ).toEqual([{ tenant_id: A }]);
        }));
    });

    describe("the governance reads (ADR-0241:24)", () => {
      const READS = [
        "SELECT public.read_eve_governance_snapshot_for_session($1::uuid) AS r",
        "SELECT public.read_eve_approval_policy_catalog_for_session($1::uuid) AS r",
        "SELECT public.read_eve_retention_categories_for_session($1::uuid) AS r",
        "SELECT public.read_eve_model_policy_catalog($1::uuid, 10) AS r",
        "SELECT public.read_eve_model_policy_versions($1::uuid, 5, 10) AS r",
      ];

      it.each(NOT_AN_OPERATOR)("refuse %s", (_label, aal) =>
        inTx(db, async () => {
          expect.hasAssertions();
          const { A, adminA } = await world();

          for (const sql of READS) {
            refusedByTheOperatorCheck(await as(adminA, aal, sql, [A]));
          }
        }),
      );

      it("answer an aal2 operator", () =>
        inTx(db, async () => {
          const { A, opA } = await world();

          for (const sql of READS) {
            const answer = await as(opA, "aal2", sql, [A]);
            expect(answer.ok, `${sql}: ${answer.message}`).toBe(true);
            expect(readColumn(answer.rows[0], "r")).not.toBeNull();
          }

          const snapshot = readColumn(
            (
              await as(
                opA,
                "aal2",
                "SELECT public.read_eve_governance_snapshot_for_session($1::uuid) AS r",
                [A],
              )
            ).rows[0],
            "r",
          );

          expect(snapshot).toMatchObject({ id: "global" });
        }));
    });

    describe("Eve rows through the Data API's policies (ADR-0241:24)", () => {
      const count = async (
        who: Caller,
        aal: Aal,
        table: string,
        tenant: string,
      ) => {
        const answer = await as(
          who,
          aal,
          `SELECT count(*)::int AS n FROM public.${table} WHERE tenant_id = $1`,
          [tenant],
        );

        expect(answer.ok, answer.message).toBe(true);

        return readInteger(readColumn(answer.rows[0], "n"));
      };

      it("a tenant administrator who is not an operator reads no Eve row of the organization, at aal1 or aal2; an aal1 operator reads none; an aal2 operator reads them; another organization's operator reads none", () =>
        inTx(db, async () => {
          const { A, adminA, opA, opB } = await world();
          await auditRow(A, opA.user);
          await permitBudget(A, opA);
          const grant = await budgetGrant(opA, "aal2", randomUUID());
          expect(grant.ok, grant.message).toBe(true);

          for (const table of [
            "eve_audit_events",
            "eve_budget_emergency_overrides",
            "eve_policy_decisions",
          ]) {
            expect(
              readInteger(
                readColumn(
                  (
                    await db.query(
                      `SELECT count(*)::int AS n FROM public.${table} WHERE tenant_id = $1`,
                      [A],
                    )
                  ).rows[0],
                  "n",
                ),
              ),
              `${table} fixture`,
            ).toBeGreaterThan(0);
            await expect(count(adminA, "aal1", table, A), table).resolves.toBe(
              0,
            );
            await expect(count(adminA, "aal2", table, A), table).resolves.toBe(
              0,
            );
            await expect(count(opA, "aal1", table, A), table).resolves.toBe(0);
            await expect(
              count(opA, "aal2", table, A),
              table,
            ).resolves.toBeGreaterThan(0);
            await expect(count(opB, "aal2", table, A), table).resolves.toBe(0);
          }
        }));

      it("no signed-in SELECT policy of an Eve table admits a session by eve.manage", async () => {
        const policies = (
          await db.query<{ tablename: string; qual: string }>(
            `SELECT tablename, qual FROM pg_catalog.pg_policies
              WHERE schemaname = 'public' AND tablename ~ '^eve_'
                AND cmd = 'SELECT' AND 'authenticated' = ANY (roles)`,
          )
        ).rows;

        expect(policies.length).toBeGreaterThanOrEqual(29);

        for (const policy of policies) {
          expect(policy.qual, policy.tablename).not.toContain("eve.manage");
        }
      });
    });
  },
);
