import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  asRoleInTx,
  attempt,
  caller,
  endSessions,
  eveOrg,
  humanContext,
  inTx,
  onOperatorList,
  revoke,
  suspend,
  verifiedOperator,
} from "./eve-human-commands-harness";
import type { Answer, Caller } from "./eve-human-commands-harness";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { evaluateEveLaunchReadiness } from "../../../../packages/api/src/eve/launch-readiness/evaluator";
import { hashEveLaunchManifest } from "../../../../packages/api/src/eve/launch-readiness/manifest-hash";
import {
  eveLaunchManifestDocumentSchema,
  eveLaunchStoredManifestDocumentSchema,
} from "../../../../packages/api/src/eve/launch-readiness/schema";
import {
  EVE_LAUNCH_COMPOSITION_CHECK_IDS,
  EVE_LAUNCH_REVERSAL_CHECK_IDS,
  EVE_LAUNCH_RUNBOOKS,
  EVE_LAUNCH_RUNBOOK_IDS,
  EVE_LAUNCH_SLICE_IDS,
} from "../../../../packages/api/src/eve/launch-readiness/types";
import { Replay } from "../issue-2674/privileges-harness";
import { waitsOn } from "../issue-2678/harness";

import type { EveLaunchManifestDocument } from "../../../../packages/api/src/eve/launch-readiness/types";
import {
  readBoolean,
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

type Options = { aal?: string; headers?: Record<string, string> | null };

type Target = { stateVersion: number; policyVersion: number };

type ManifestOptions = Options & { doc?: unknown; hash?: string };

function evidenceItem<T>(item: T | undefined) {
  if (item === undefined) {
    throw new TypeError("Missing launch evidence item");
  }

  return item;
}

const POLICY_HASH = "d".repeat(64);
const EVAL_REVISION = "c".repeat(64);
const REVISION = "b".repeat(40);
const MIGRATION = "20270122010000_eve_launch_commands";

const CANARY = {
  state_visible: true,
  trigger_gate_current: true,
  audit_recorded: true,
  budget_enforced: true,
  notification_safe: true,
  non_destructive_canary: true,
};

const LAUNCH_STOPS = [
  "emergency_off = true",
  "policy_status = 'not_configured'",
  ...[
    "all_automation",
    "active_runs",
    "github_actions",
    "production_writes",
    "sandbox_networking",
    "dynamic_workflows",
    "model_policy_changes",
  ].map(
    (key) =>
      `kill_switch_state = jsonb_set(kill_switch_state, '{${key}}', 'true')`,
  ),
];

const expectedLaunchId: unknown = expect.any(String);
const platformMessage: unknown = expect.stringMatching(/^platform: /);
const expectedVersion: unknown = expect.any(Number);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 Eve human commands, C: the launch family under the guard and the platform commands, and the budget emergency grant on the caller's session (real stack, every test rolled back; D-18, AL-2910 under ADR-0241:23, every Eve endpoint enforces a verified operator identity with MFA: A's and B's acting administrators are on the operator list with an aal2 session, and A's outsider is an administrator who is not)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function world() {
      const A = await eveOrg(db, "A");
      const B = await eveOrg(db, "B");
      const adminA = await verifiedOperator(db, A);
      const outsiderA = await caller(db, A, "admin");
      const opA = await caller(db, A, "admin");
      await onOperatorList(db, opA);
      const opA2 = await caller(db, A, "admin");
      await onOperatorList(db, opA2);
      const adminB = await verifiedOperator(db, B);
      const opB = await caller(db, B, "admin");
      await onOperatorList(db, opB);

      return { A, B, adminA, outsiderA, opA, opA2, adminB, opB };
    }

    async function asOperator(
      who: Caller,
      sql: string,
      params: unknown[],
      options: Options = {},
    ): Promise<Answer> {
      const ctx = await humanContext(db, who, options.headers ?? null);

      const claims = JSON.stringify({
        ...readRow(JSON.parse(ctx.claims)),
        aal: options.aal ?? "aal2",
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

    async function asService(sql: string, params: unknown[] = []) {
      await db.query(
        `SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true),
                set_config('request.jwt.claim.role', 'service_role', true)`,
      );
      const answer = await asRoleInTx(db, "service_role", sql, params);
      await db.query(
        "SELECT set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.role', '', true), set_config('app.current_tenant_id', '', true)",
      );

      return answer;
    }

    const compactToken = () =>
      [`eyJ${"a".repeat(12)}`, "b".repeat(12), "c".repeat(12)].join(".");

    const unordered = (rows: unknown[][]) =>
      rows.map((row) => JSON.stringify(row)).sort();

    const answer = (a: Answer) => {
      if (!a.ok) {
        throw new Error(`refused: ${a.code} ${a.message}`);
      }

      return readCommand(a.rows[0]);
    };

    async function governance() {
      const state = readRow(
        (
          await db.query(
            "SELECT state_version::int AS version, release_enabled, emergency_off, kill_switch_state FROM public.eve_governance_state WHERE id = 'global'",
          )
        ).rows[0],
      );

      return {
        ...state,
        version: readInteger(state.version),
        release_enabled: readBoolean(state.release_enabled),
        emergency_off: readBoolean(state.emergency_off),
        kill_switch_state: readRow(state.kill_switch_state),
      };
    }

    async function readyGovernance() {
      const author = readRowId(
        (await db.query("SELECT id FROM public.profiles ORDER BY id LIMIT 1"))
          .rows[0],
      );

      await db.query(
        "UPDATE public.eve_model_policies SET status = 'retired' WHERE scope_type = 'platform' AND tenant_id IS NULL AND status = 'active'",
      );

      const policyVersion = Number(
        readRow(
          (
            await db.query(
              `INSERT INTO public.eve_model_policies (
               scope_type, version, status, policy, policy_hash, eval_status,
               eval_summary, evaluated_at, activated_at, created_by_profile_id)
             VALUES ('platform',
               (SELECT COALESCE(max(version), 0) + 1 FROM public.eve_model_policies
                 WHERE scope_type = 'platform' AND tenant_id IS NULL),
               'active', '{}', $1, 'passed', '{"status":"passed","checks":[]}', now(), now(), $2)
             RETURNING version`,
              [POLICY_HASH, author],
            )
          ).rows[0],
        ).version,
      );

      await db.query(
        `UPDATE public.eve_governance_state SET
           release_enabled = false, emergency_off = false, policy_status = 'ready',
           kill_switch_state = jsonb_build_object(
             'all_automation', false, 'active_runs', false, 'github_actions', false,
             'production_writes', false, 'sandbox_networking', false,
             'dynamic_workflows', false, 'model_policy_changes', false,
             'force_approval', true),
           state_version = state_version + 1
         WHERE id = 'global'`,
      );

      return { policyVersion, stateVersion: (await governance()).version };
    }

    function launchTarget(target: Target) {
      return {
        deploymentId: "dpl-eve-c",
        environment: "production" as const,
        evalConfigRevision: EVAL_REVISION,
        governanceStateVersion: target.stateVersion,
        migrationVersion: MIGRATION,
        modelPolicyRevision: POLICY_HASH,
        policyVersion: target.policyVersion,
        revision: REVISION,
      };
    }

    function document(target: Target): EveLaunchManifestDocument {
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
        observations: ["Launch fixture."],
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
        schemaVersion: "eve-launch-manifest-v1",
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

    const createManifest = (
      who: Caller,
      target: Target,
      options: ManifestOptions = {},
    ) => {
      const doc = options.doc ?? document(target);

      return asCaller(
        db,
        who,
        "SELECT public.create_eve_launch_manifest($1::uuid, $2::jsonb, $3) AS r",
        [
          randomUUID(),
          JSON.stringify(doc),
          options.hash ??
            hashEveLaunchManifest(eveLaunchManifestDocumentSchema.parse(doc)),
        ],
        options.headers ?? null,
      );
    };

    const emergencyOff = async (who: Caller, options: Options = {}) =>
      await asOperator(
        who,
        "SELECT public.engage_eve_emergency_off($1::bigint, 'Incident drill') AS r",
        [(await governance()).version],
        options,
      );

    const releaseControl = async (
      who: Caller,
      mode: string,
      options: Options = {},
    ) =>
      await asOperator(
        who,
        "SELECT public.set_eve_release_control($1, $2::bigint, 'Release safety review') AS r",
        [mode, (await governance()).version],
        options,
      );

    const grantPermission = (
      who: Caller,
      profile: string,
      permission: string,
      options: Options = {},
    ) =>
      asOperator(
        who,
        "SELECT public.grant_eve_launch_permission($1::uuid, $2, true, 'Launch reviewer for the canary') AS r",
        [profile, permission],
        options,
      );

    const review = (
      who: Caller,
      manifest: string,
      role: "release" | "security",
      options: Options & { decision?: "rejected" } = {},
    ) =>
      asOperator(
        who,
        "SELECT public.review_eve_launch_manifest($1::uuid, $2, $3, 'Evidence verified.') AS r",
        [manifest, role, options.decision ?? "approved"],
        options,
      );

    type ActivateOptions = Options & {
      stateVersion?: number;
      runtime?: ReturnType<typeof launchTarget>;
      attestation?: string;
    };

    async function attest(
      who: Caller,
      manifest: unknown,
      runtime: ReturnType<typeof launchTarget>,
    ) {
      const attested = await asService(
        "SELECT public.attest_eve_launch_runtime($1::uuid, $2::uuid, $3::uuid, $4::jsonb) AS r",
        [who.tenant, manifest, who.user, JSON.stringify(runtime)],
      );

      if (!attested.ok) {
        throw new Error(
          `attestation refused: ${attested.code} ${attested.message}`,
        );
      }

      return readText(readRow(attested.rows[0]).r);
    }

    const activate = async (
      who: Caller,
      manifest: ReturnType<typeof readRow>,
      target: Target,
      options: ActivateOptions = {},
    ) => {
      const attestation =
        options.attestation ??
        (await attest(
          who,
          manifest.id,
          options.runtime ?? launchTarget(target),
        ));

      return await asOperator(
        who,
        `SELECT public.activate_eve_launch_manifest($1::uuid, $2, $3::uuid, $4::bigint,
           'Every readiness check passed.') AS r`,
        [
          manifest.id,
          manifest.content_hash,
          attestation,
          options.stateVersion ?? (await governance()).version,
        ],
        options,
      );
    };

    const closeCanary = (
      who: Caller,
      launch: string,
      status: "completed" | "failed",
      options: Options & { results?: Partial<typeof CANARY> } = {},
    ) =>
      asOperator(
        who,
        "SELECT public.close_eve_launch_canary($1::uuid, $2, $3::jsonb, 'Canary observed for the full window.') AS r",
        [launch, status, JSON.stringify({ ...CANARY, ...options.results })],
        options,
      );

    async function launchState(tenant: string) {
      const rows = async (sql: string) =>
        readRows((await db.query(sql, [tenant])).rows).map((r) =>
          readRow(r.row),
        );

      return {
        manifests: await rows(
          "SELECT to_jsonb(m) AS row FROM public.eve_launch_manifests AS m WHERE m.tenant_id = $1 ORDER BY m.id",
        ),
        reviews: await rows(
          "SELECT to_jsonb(v) AS row FROM public.eve_launch_reviews AS v WHERE v.tenant_id = $1 ORDER BY v.id",
        ),
        records: await rows(
          "SELECT to_jsonb(l) AS row FROM public.eve_launch_records AS l WHERE l.tenant_id = $1 ORDER BY l.id",
        ),
        grants: await rows(
          "SELECT to_jsonb(g) AS row FROM public.eve_launch_permission_grants AS g WHERE g.tenant_id = $1 ORDER BY g.id",
        ),
        audit: await rows(
          "SELECT to_jsonb(e) AS row FROM public.eve_audit_events AS e WHERE e.tenant_id = $1 AND e.action LIKE 'launch.%' ORDER BY e.created_at, e.id",
        ),
      };
    }

    async function storedLaunch(
      tenant: string,
      profile: string,
      deadline: "due" | "open",
    ) {
      const audit = readRowId(
        (
          await db.query(
            `INSERT INTO public.eve_audit_events (
             tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
             initiator_type, initiator_id, policy_id, policy_status, action, target,
             result, model_role, evidence_summary, change_summary, decision_summary,
             debug_metadata, redaction_version)
           VALUES ($1, $2::uuid::text, $2::uuid, 'super_admin', 'admin', 'authenticated_admin', $2::uuid::text,
             'eve-final-launch-v1', 'ready', 'launch.activated', 'launch_manifest:fixture',
             'succeeded', 'not_used', '{}', '{}', 'Fixture activation.', '{}', 'eve-audit-v1')
           RETURNING id`,
            [tenant, profile],
          )
        ).rows[0],
      );

      const manifest = readRowId(
        (
          await db.query(
            `INSERT INTO public.eve_launch_manifests (
             tenant_id, status, content_hash, environment, revision, deployment_id,
             migration_version, governance_state_version, policy_version,
             model_policy_revision, eval_config_revision, generated_at, expires_at,
             document, evaluation, audit_id, created_by_profile_id, retention_expires_at)
           VALUES ($1, 'active', $2, 'production', $3, 'dpl-fixture', $4, 1, 1, $5, $6,
             now() - interval '1 hour', now() + interval '1 hour',
             '{"schemaVersion":"eve-launch-manifest-v1"}',
             '{"ready":true,"blockers":[]}', $7, $8, now() + interval '365 days')
           RETURNING id`,
            [
              tenant,
              randomUUID().replaceAll("-", "").padEnd(64, "0"),
              REVISION,
              MIGRATION,
              POLICY_HASH,
              EVAL_REVISION,
              audit,
              profile,
            ],
          )
        ).rows[0],
      );

      const launch = readRowId(
        (
          await db.query(
            deadline === "due"
              ? `INSERT INTO public.eve_launch_records (tenant_id, manifest_id, status, activated_by_profile_id,
                 activation_audit_id, activated_at, canary_deadline)
               VALUES ($1, $2, 'active', $3, $4, now() - interval '20 minutes', now() - interval '5 minutes')
               RETURNING id`
              : `INSERT INTO public.eve_launch_records (tenant_id, manifest_id, status, activated_by_profile_id,
                 activation_audit_id, canary_deadline)
               VALUES ($1, $2, 'active', $3, $4, now() + interval '15 minutes')
               RETURNING id`,
            [tenant, manifest, profile, audit],
          )
        ).rows[0],
      );

      await db.query(
        "UPDATE public.eve_governance_state SET release_enabled = true, emergency_off = false, state_version = state_version + 1 WHERE id = 'global'",
      );

      return { manifest, launch };
    }

    async function expiredManifest(
      tenant: string,
      profile: string,
      session = db,
    ) {
      const audit = readRowId(
        (
          await session.query(
            `INSERT INTO public.eve_audit_events (
             tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
             initiator_type, initiator_id, policy_id, policy_status, action, target,
             result, model_role, evidence_summary, change_summary, decision_summary,
             debug_metadata, redaction_version)
           VALUES ($1, $2::uuid::text, $2::uuid, 'admin', 'admin', 'authenticated_admin', $2::uuid::text,
             'eve-final-launch-v1', 'ready', 'launch.manifest_created', 'launch-target:fixture',
             'succeeded', 'not_used', '{}', '{}', 'Fixture manifest.', '{}', 'eve-audit-v1')
           RETURNING id`,
            [tenant, profile],
          )
        ).rows[0],
      );

      return readRowId(
        (
          await session.query(
            `INSERT INTO public.eve_launch_manifests (
             tenant_id, status, content_hash, environment, revision, deployment_id,
             migration_version, governance_state_version, policy_version,
             model_policy_revision, eval_config_revision, generated_at, expires_at,
             document, evaluation, audit_id, created_by_profile_id, created_at,
             retention_expires_at)
           VALUES ($1, 'completed', $2, 'production', $3, 'dpl-expired', $4, 1, 1, $5, $6,
             now() - interval '400 days', now() - interval '399 days 12 hours',
             '{"schemaVersion":"eve-launch-manifest-v1"}',
             '{"ready":true,"blockers":[]}', $7, $8, now() - interval '400 days',
             now() - interval '1 day')
           RETURNING id`,
            [
              tenant,
              randomUUID().replaceAll("-", "").padEnd(64, "0"),
              REVISION,
              MIGRATION,
              POLICY_HASH,
              EVAL_REVISION,
              audit,
              profile,
            ],
          )
        ).rows[0],
      );
    }

    const grantRow = (tenant: string, profile: string, permission: string) =>
      db.query(
        `INSERT INTO public.eve_launch_permission_grants
           (tenant_id, profile_id, permission, is_active, granted_by_profile_id, reason)
         VALUES ($1, $2, $3, true, $2, 'Fixture grant')`,
        [tenant, profile, permission],
      );

    describe("the launch, step by step, in A: each step by the caller the delta names, and every row names A and the caller", () => {
      it("A's administrator creates the manifest, A's operators grant, review, activate and close the canary, and each step writes its audit row in A", () =>
        inTx(db, async () => {
          const { A, B, adminA, opA, opA2 } = await world();
          const target = await readyGovernance();
          const beforeB = await launchState(B);

          const manifest = answer(await createManifest(adminA, target));
          expect(manifest).toMatchObject({
            tenant_id: A,
            status: "evidence_passed",
            created_by_profile_id: adminA.user,
          });

          expect(
            answer(await grantPermission(opA, opA.user, "release.review")),
          ).toEqual({
            profileId: opA.user,
            permission: "release.review",
            enabled: true,
          });
          answer(await grantPermission(opA, opA2.user, "release.review"));
          answer(await grantPermission(opA, opA.user, "release.activate"));

          expect(
            answer(await review(opA, readText(manifest.id), "release")),
          ).toMatchObject({
            manifestId: manifest.id,
            reviewerProfileId: opA.user,
            reviewerRole: "release",
            decision: "approved",
          });
          answer(await review(opA2, readText(manifest.id), "security"));

          const ready = readRow((await launchState(A)).manifests[0]);
          expect(ready.status).toBe("ready");
          const activated = answer(await activate(opA, ready, target));
          expect(activated).toEqual({
            launchId: expectedLaunchId,
            stateVersion: target.stateVersion + 1,
          });
          await expect(governance()).resolves.toMatchObject({
            release_enabled: true,
            emergency_off: false,
          });

          expect(
            answer(
              await closeCanary(opA, readText(activated.launchId), "completed"),
            ),
          ).toEqual({ launchId: activated.launchId, status: "completed" });

          const after = await launchState(A);
          expect(after.manifests).toEqual([
            expect.objectContaining({ tenant_id: A, status: "completed" }),
          ]);
          expect(after.records).toEqual([
            expect.objectContaining({
              tenant_id: A,
              status: "completed",
              activated_by_profile_id: opA.user,
            }),
          ]);
          expect(after.reviews).toHaveLength(2);
          expect(after.grants).toHaveLength(3);

          for (const row of [...after.reviews, ...after.grants]) {
            expect(row.tenant_id).toBe(A);
          }

          expect(
            unordered(
              after.audit.map((e) => [
                e.action,
                e.actor_profile_id,
                e.actor_role,
              ]),
            ),
          ).toEqual(
            unordered([
              ["launch.manifest_created", adminA.user, "admin"],
              ["launch.permission_set", opA.user, "super_admin"],
              ["launch.permission_set", opA.user, "super_admin"],
              ["launch.permission_set", opA.user, "super_admin"],
              ["launch.manifest_reviewed", opA.user, "super_admin"],
              ["launch.manifest_reviewed", opA2.user, "super_admin"],
              ["launch.activated", opA.user, "super_admin"],
              ["launch.canary_closed", opA.user, "super_admin"],
            ]),
          );

          for (const e of after.audit) {
            expect(e).toMatchObject({
              tenant_id: A,
              identity_mode: "admin",
              initiator_type: "authenticated_admin",
            });
          }

          await expect(launchState(B)).resolves.toEqual(beforeB);
        }));

      it("D-18, AL-2910 under ADR-0241:23 (emergency off included, with zero tenantAdministrator exemption): A's administrator who is not a verified operator is refused emergency off on an aal1 and an aal2 session with governance and both launches unchanged; A's operator on an aal2 session engages it, which rolls back the one active launch though it was recorded under B, and disables release and clears emergency off", () =>
        inTx(db, async () => {
          const { A, B, outsiderA, opA, opB } = await world();
          const { manifest, launch } = await storedLaunch(B, opB.user, "open");
          const before = await governance();
          const beforeA = await launchState(A);
          const beforeB = await launchState(B);

          for (const aal of ["aal1", "aal2"]) {
            await expect(
              emergencyOff(outsiderA, { aal }),
            ).resolves.toMatchObject({
              ok: false,
              code: "42501",
              message: platformMessage,
            });
          }

          await expect(governance()).resolves.toEqual(before);
          await expect(launchState(A)).resolves.toEqual(beforeA);
          await expect(launchState(B)).resolves.toEqual(beforeB);

          expect(answer(await emergencyOff(opA))).toEqual({
            stateVersion: expectedVersion,
          });
          const stopped = await governance();
          expect(stopped).toMatchObject({
            release_enabled: false,
            emergency_off: true,
          });
          expect(stopped.kill_switch_state).toMatchObject({
            all_automation: true,
            active_runs: true,
          });
          const inB = await launchState(B);
          expect(inB.records).toEqual([
            expect.objectContaining({
              id: launch,
              status: "rolled_back",
              canary_results: { safetyControlTriggered: true },
            }),
          ]);
          expect(inB.manifests).toEqual([
            expect.objectContaining({ id: manifest, status: "rolled_back" }),
          ]);
          const inA = await launchState(A);
          expect(inA.audit).toEqual([
            expect.objectContaining({
              tenant_id: A,
              action: "launch.safety_control",
              actor_profile_id: opA.user,
              actor_role: "admin",
              target: "eve:global",
              evidence_summary:
                '{"mode": "emergency_off", "reason": "Incident drill"}',
            }),
          ]);
          expect(readRow(inB.records[0]).close_audit_id).toBe(
            readRow(inA.audit[0]).id,
          );

          answer(await releaseControl(opA, "clear_emergency"));
          await expect(governance()).resolves.toMatchObject({
            release_enabled: false,
            emergency_off: false,
          });
          answer(await releaseControl(opA, "disable"));
          await expect(governance()).resolves.toMatchObject({
            release_enabled: false,
            emergency_off: false,
          });
          expect(
            unordered(
              (await launchState(A)).audit.map((e) => [
                e.actor_profile_id,
                e.actor_role,
              ]),
            ),
          ).toEqual(
            unordered([
              [opA.user, "admin"],
              [opA.user, "super_admin"],
              [opA.user, "super_admin"],
            ]),
          );
        }));

      it("a stale state version stops emergency off and the release control, and nothing changes", () =>
        inTx(db, async () => {
          const { A, adminA, opA } = await world();
          const before = await governance();

          for (const stale of [
            await asCaller(
              db,
              adminA,
              "SELECT public.engage_eve_emergency_off($1::bigint, 'Incident drill') AS r",
              [before.version - 1],
            ),
            await asOperator(
              opA,
              "SELECT public.set_eve_release_control('disable', $1::bigint, 'Release safety review') AS r",
              [before.version - 1],
            ),
          ]) {
            expect(stale).toMatchObject({
              ok: false,
              code: "40001",
              message: "stale_eve_governance_state",
            });
          }

          await expect(governance()).resolves.toEqual(before);
          expect((await launchState(A)).audit).toEqual([]);
        }));
    });

    describe("the organization comes from the session and the stored row", () => {
      it("an operator of A who names B's manifest or launch is answered as missing, and nothing changes in A or B", () =>
        inTx(db, async () => {
          const { A, B, opA, opB } = await world();
          const target = await readyGovernance();
          await grantRow(A, opA.user, "release.review");
          await grantRow(A, opA.user, "release.activate");
          const inB = await storedLaunch(B, opB.user, "open");
          const beforeA = await launchState(A);
          const beforeB = await launchState(B);
          const governed = await governance();

          const foreignAttestation = await asService(
            "SELECT public.attest_eve_launch_runtime($1::uuid, $2::uuid, $3::uuid, $4::jsonb) AS r",
            [A, inB.manifest, opA.user, JSON.stringify(launchTarget(target))],
          );

          expect(foreignAttestation).toMatchObject({
            ok: false,
            code: "P0002",
            message: "missing_eve_launch_manifest",
          });

          const bAttestation = await attest(
            opB,
            inB.manifest,
            launchTarget(target),
          );

          for (const missing of [
            await review(opA, inB.manifest, "release"),
            await activate(
              opA,
              { id: inB.manifest, content_hash: "0".repeat(64) },
              target,
              { attestation: bAttestation },
            ),
            await closeCanary(opA, inB.launch, "failed"),
          ]) {
            expect(missing).toMatchObject({ ok: false, code: "P0002" });
          }

          await expect(launchState(A)).resolves.toEqual(beforeA);
          await expect(launchState(B)).resolves.toEqual(beforeB);
          await expect(governance()).resolves.toEqual(governed);
        }));

      it("a grant to an operator whose only live row is in B is answered as missing", () =>
        inTx(db, async () => {
          const { A, B, opA, opB } = await world();
          const beforeA = await launchState(A);
          const beforeB = await launchState(B);
          await expect(
            grantPermission(opA, opB.user, "release.review"),
          ).resolves.toMatchObject({ ok: false, code: "P0002" });
          await expect(launchState(A)).resolves.toEqual(beforeA);
          await expect(launchState(B)).resolves.toEqual(beforeB);
        }));

      it("refuses every command whose request names another organization than the caller's row (42501), writing nothing", () =>
        inTx(db, async () => {
          const { A, B, adminA, opA } = await world();
          const target = await readyGovernance();
          await grantRow(B, opA.user, "release.review");
          const beforeA = await launchState(A);
          const beforeB = await launchState(B);
          const governed = await governance();

          const humanElsewhere = {
            headers: {
              "x-asym-tenant": B,
              "x-asym-assignment": adminA.assignment,
            },
          };

          const operatorElsewhere = {
            headers: {
              "x-asym-tenant": B,
              "x-asym-assignment": opA.assignment,
            },
          };

          for (const refused of [
            await createManifest(adminA, target, humanElsewhere),
            await emergencyOff(adminA, humanElsewhere),
            await releaseControl(opA, "disable", operatorElsewhere),
            await grantPermission(
              opA,
              opA.user,
              "release.review",
              operatorElsewhere,
            ),
          ]) {
            expect(refused).toMatchObject({ ok: false, code: "42501" });
          }

          await expect(launchState(A)).resolves.toEqual(beforeA);
          await expect(launchState(B)).resolves.toEqual(beforeB);
          await expect(governance()).resolves.toEqual(governed);
        }));
    });

    describe("every other caller is refused, with nothing written", () => {
      it.each([
        ["staff without the flag", "staff"],
        ["a donor", "donor"],
        ["a revoked administrator", "revoked"],
        ["the administrator of a suspended organization", "suspended"],
      ] as const)(
        "manifest creation and emergency off refuse %s",
        (_label, kind) =>
          inTx(db, async () => {
            const { A, adminA } = await world();
            const target = await readyGovernance();
            let who: Caller = adminA;

            if (kind === "staff" || kind === "donor") {
              who = await caller(db, A, kind);
            }

            if (kind === "revoked") {
              await revoke(db, adminA);
            }

            if (kind === "suspended") {
              await suspend(db, A);
            }

            const before = await launchState(A);
            const governed = await governance();

            for (const refused of [
              await createManifest(who, target),
              await emergencyOff(who),
            ]) {
              expect(refused).toMatchObject({ ok: false, code: "42501" });
            }

            await expect(launchState(A)).resolves.toEqual(before);
            await expect(governance()).resolves.toEqual(governed);
          }),
      );

      it.each([
        ["an administrator who is not on the operator list", "not_operator"],
        ["an operator administrator whose session has one factor", "aal1"],
        ["an operator with no administrator row in A", "elsewhere"],
        ["an operator whose row in A is staff without the flag", "staff"],
        ["an operator with no launch grant", "no_grant"],
      ] as const)("the platform commands refuse %s", (_label, kind) =>
        inTx(db, async () => {
          const { A, adminA, outsiderA, opA, opB } = await world();
          const target = await readyGovernance();
          const manifest = answer(await createManifest(adminA, target));
          let who: Caller = opA;
          let options: Options = {};

          if (kind === "not_operator") {
            who = outsiderA;
          }

          if (kind === "aal1") {
            options = { aal: "aal1" };
          }

          if (kind === "elsewhere") {
            who = opB;
            options = {
              headers: {
                "x-asym-tenant": A,
                "x-asym-assignment": opB.assignment,
              },
            };
          }

          if (kind === "staff") {
            who = await caller(db, A, "staff");
            await onOperatorList(db, who);
          }

          if (kind !== "no_grant") {
            await grantRow(A, who.user, "release.review");
            await grantRow(A, who.user, "release.activate");
          }

          const before = await launchState(A);
          const governed = await governance();

          const attestation = await attest(
            opA,
            manifest.id,
            launchTarget(target),
          );

          const refusals = [
            await review(who, readText(manifest.id), "release", options),
            await activate(who, manifest, target, { ...options, attestation }),
          ];

          if (kind !== "no_grant") {
            refusals.push(
              await releaseControl(who, "disable", options),
              await grantPermission(who, opA.user, "release.review", options),
            );
          }

          for (const refused of refusals) {
            expect(refused).toMatchObject({ ok: false, code: "42501" });
          }

          await expect(launchState(A)).resolves.toEqual(before);
          await expect(governance()).resolves.toEqual(governed);
        }),
      );
    });

    async function readyManifest(actors: {
      A: string;
      adminA: Caller;
      opA: Caller;
      opA2: Caller;
    }) {
      const target = await readyGovernance();
      const created = answer(await createManifest(actors.adminA, target));
      await grantRow(actors.A, actors.opA.user, "release.review");
      await grantRow(actors.A, actors.opA2.user, "release.review");
      await grantRow(actors.A, actors.opA.user, "release.activate");
      await grantRow(actors.A, actors.opA2.user, "release.activate");
      answer(await review(actors.opA, readText(created.id), "release"));
      answer(await review(actors.opA2, readText(created.id), "security"));
      const manifest = readRow((await launchState(actors.A)).manifests[0]);
      expect(manifest.status).toBe("ready");

      return { target, manifest };
    }

    describe("the database derives readiness and the hash, and checks them again at activation", () => {
      it("a complete document is stored with the evaluation and hash the server computes for it", () =>
        inTx(db, async () => {
          const { adminA } = await world();
          const target = await readyGovernance();
          const doc = document(target);

          const manifest = answer(
            await createManifest(adminA, target, { doc }),
          );

          expect(manifest).toMatchObject({
            status: "evidence_passed",
            content_hash: hashEveLaunchManifest(doc),
            evaluation: { ready: true, blockers: [], evidenceCount: 72 },
          });
        }));

      it("stores whole-number JSONB versions written as 1.0 and refuses fractions", () =>
        inTx(db, async () => {
          const { adminA } = await world();
          const doc = document({ stateVersion: 1, policyVersion: 1 });

          const submit = (id: string, versions: string) =>
            asCaller(
              db,
              adminA,
              `SELECT public.create_eve_launch_manifest($1::uuid,
               jsonb_set($2::jsonb, '{target}', ($2::jsonb->'target') || $3::jsonb),
               $4) AS r`,
              [id, JSON.stringify(doc), versions, hashEveLaunchManifest(doc)],
            );

          for (const value of [
            '{"governanceStateVersion":1.4}',
            '{"policyVersion":1.4}',
          ]) {
            await expect(submit(randomUUID(), value)).resolves.toMatchObject({
              ok: false,
              code: "22023",
              message: "invalid_eve_launch_manifest",
            });
          }

          const id = randomUUID();
          expect(
            answer(
              await submit(
                id,
                '{"governanceStateVersion":1.0,"policyVersion":1.0}',
              ),
            ).id,
          ).toBe(id);
          expect(
            (
              await db.query(
                "SELECT governance_state_version::int AS governance, policy_version::int AS policy FROM public.eve_launch_manifests WHERE id=$1",
                [id],
              )
            ).rows,
          ).toEqual([{ governance: 1, policy: 1 }]);
        }));

      it("an incomplete document, an unknown key and a hash that is not the document's are refused (22023), writing nothing", () =>
        inTx(db, async () => {
          const { A, adminA } = await world();
          const target = await readyGovernance();
          const before = await launchState(A);

          const incomplete = {
            schemaVersion: "eve-launch-manifest-v1",
            generatedAt: new Date(Date.now() - 60_000).toISOString(),
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            target: launchTarget(target),
          };

          const tokenSummary = document(target);
          evidenceItem(tokenSummary.composition[0]).evidence.summary =
            compactToken();

          for (const doc of [
            incomplete,
            { ...document(target), note: "unknown key" },
            tokenSummary,
          ]) {
            await expect(
              createManifest(adminA, target, {
                doc,
                hash: "a".repeat(64),
              }),
            ).resolves.toMatchObject({
              ok: false,
              code: "22023",
              message: "invalid_eve_launch_manifest",
            });
          }

          await expect(
            createManifest(adminA, target, { hash: "a".repeat(64) }),
          ).resolves.toMatchObject({
            ok: false,
            code: "22023",
            message: "eve_launch_manifest_hash_mismatch",
          });
          await expect(launchState(A)).resolves.toEqual(before);
        }));

      it("text and runbook paths are bounded in code points as the server schema counts them, and a runbook path carrying a compact token is refused (22023), writing nothing", () =>
        inTx(db, async () => {
          const { A, adminA } = await world();
          const target = await readyGovernance();
          const wide = (count: number) => "\u{1F600}".repeat(count);
          const atLimit = document(target);
          evidenceItem(atLimit.composition[0]).evidence.summary = wide(500);
          evidenceItem(atLimit.runbooks[0]).owner = wide(500);
          evidenceItem(atLimit.runbooks[1]).path = wide(300);
          expect(
            eveLaunchManifestDocumentSchema.safeParse(atLimit).success,
          ).toBe(true);

          const stored = answer(
            await createManifest(adminA, target, { doc: atLimit }),
          );

          expect(
            eveLaunchStoredManifestDocumentSchema.safeParse(stored.document)
              .success,
          ).toBe(true);
          const before = await launchState(A);
          const wideSummary = document(target);
          evidenceItem(wideSummary.composition[0]).evidence.summary = wide(501);
          const wideOwner = document(target);
          evidenceItem(wideOwner.runbooks[0]).owner = wide(501);
          const widePath = document(target);
          evidenceItem(widePath.runbooks[0]).path = wide(301);
          const tokenPath = document(target);
          evidenceItem(tokenPath.runbooks[0]).path =
            `${evidenceItem(tokenPath.runbooks[0]).path}?t=${compactToken()}`;

          for (const doc of [wideSummary, wideOwner, widePath, tokenPath]) {
            expect(eveLaunchManifestDocumentSchema.safeParse(doc).success).toBe(
              false,
            );
            await expect(
              createManifest(adminA, target, {
                doc,
                hash: "a".repeat(64),
              }),
            ).resolves.toMatchObject({
              ok: false,
              code: "22023",
              message: "invalid_eve_launch_manifest",
            });
          }

          await expect(launchState(A)).resolves.toEqual(before);
        }));

      it("refuses blank runbook paths even when the supplied hash matches the document", () =>
        inTx(db, async () => {
          const { A, adminA } = await world();
          const target = await readyGovernance();
          const before = await launchState(A);

          for (const path of ["\t", "\u00A0", " \t\u2003\uFEFF"]) {
            const doc = document(target);
            evidenceItem(doc.runbooks[0]).path = path;
            expect(eveLaunchManifestDocumentSchema.safeParse(doc).success).toBe(
              false,
            );

            const { rows } = await db.query(
              "SELECT encode(sha256(convert_to(private.eve_launch_canonical('manifest', $1::jsonb), 'UTF8')), 'hex') AS hash",
              [JSON.stringify(doc)],
            );

            await expect(
              createManifest(adminA, target, {
                doc,
                hash: readText(readRow(rows[0]).hash),
              }),
            ).resolves.toMatchObject({
              ok: false,
              code: "22023",
              message: "invalid_eve_launch_manifest",
            });
          }

          await expect(launchState(A)).resolves.toEqual(before);
        }));

      it("a missing slice or a failed evidence item is stored not ready with the server's blockers, and is not reviewed", () =>
        inTx(db, async () => {
          const { A, adminA, opA } = await world();
          const target = await readyGovernance();
          await grantRow(A, opA.user, "release.review");
          const missing = document(target);
          missing.slices = missing.slices.filter(
            (slice) => slice.sliceId !== "436",
          );
          const failed = document(target);
          evidenceItem(failed.reversal[0]).evidence.result = "failed";
          const late = document(target);
          evidenceItem(late.runbooks[0]).evidence.observedAt = new Date(
            Date.now() - 30_000,
          ).toISOString();

          for (const doc of [missing, failed, late]) {
            const server = evaluateEveLaunchReadiness({ document: doc });
            expect(server.ready).toBe(false);

            const manifest = answer(
              await createManifest(adminA, target, { doc }),
            );

            expect(manifest).toMatchObject({
              status: "not_ready",
              evaluation: {
                ready: false,
                blockers: server.blockers,
                evidenceCount: server.evidenceCount,
              },
            });
            await expect(
              review(opA, readText(manifest.id), "release"),
            ).resolves.toMatchObject({
              ok: false,
              code: "55000",
              message: "eve_launch_not_ready",
            });
          }

          expect((await launchState(A)).reviews).toEqual([]);
        }));

      it("the author of a manifest may not review it, and it is ready only with an approval in each of the two roles and no rejection", () =>
        inTx(db, async () => {
          const { A, adminA, outsiderA, opA, opA2 } = await world();
          await onOperatorList(db, outsiderA);
          const target = await readyGovernance();
          const id = readText(answer(await createManifest(adminA, target)).id);

          for (const who of [adminA, outsiderA, opA, opA2]) {
            await grantRow(A, who.user, "release.review");
          }

          const status = async () =>
            readRow((await launchState(A)).manifests[0]).status;

          await expect(review(adminA, id, "release")).resolves.toMatchObject({
            ok: false,
            code: "55000",
            message: "eve_launch_reviewer_not_independent",
          });
          expect((await launchState(A)).reviews).toEqual([]);

          answer(await review(opA, id, "release"));
          await expect(status()).resolves.toBe("evidence_passed");
          answer(await review(opA2, id, "release"));
          await expect(status()).resolves.toBe("evidence_passed");
          answer(await review(opA2, id, "security"));
          await expect(status()).resolves.toBe("ready");
          answer(
            await review(outsiderA, id, "release", { decision: "rejected" }),
          );
          await expect(status()).resolves.toBe("not_ready");
        }));

      it("activation counts the reviews again, and refuses a state version or a model policy that moved after the manifest", () =>
        inTx(db, async () => {
          const w = await world();
          const { target, manifest } = await readyManifest(w);
          const governed = await governance();

          const refusedAfter = async (
            change: string,
            code: string,
            message: string,
            options: ActivateOptions = {},
          ) => {
            await db.query("SAVEPOINT moved");
            await db.query(change);
            await expect(
              activate(w.opA, manifest, target, options),
              change,
            ).resolves.toMatchObject({ ok: false, code, message });
            await db.query("ROLLBACK TO SAVEPOINT moved");
          };

          await onOperatorList(db, w.outsiderA);
          await grantRow(w.A, w.outsiderA.user, "release.review");
          await db.query("SAVEPOINT rejected");
          answer(
            await review(w.outsiderA, readText(manifest.id), "release", {
              decision: "rejected",
            }),
          );
          await refusedAfter(
            `UPDATE public.eve_launch_manifests SET status = 'ready' WHERE tenant_id = '${w.A}'`,
            "55000",
            "eve_launch_reviews_incomplete",
          );
          await db.query("ROLLBACK TO SAVEPOINT rejected");
          await refusedAfter(
            `UPDATE public.eve_launch_reviews SET reviewer_role = 'release' WHERE tenant_id = '${w.A}'`,
            "55000",
            "eve_launch_reviews_incomplete",
          );

          await refusedAfter(
            "UPDATE public.eve_governance_state SET state_version = state_version + 1 WHERE id = 'global'",
            "40001",
            "stale_eve_governance_state",
          );
          await refusedAfter(
            "SELECT 1",
            "40001",
            "stale_eve_governance_state",
            { stateVersion: governed.version - 1 },
          );

          for (const moved of [
            `policy_hash = '${"f".repeat(64)}'`,
            "status = 'retired'",
            "eval_status = 'failed'",
            "version = version + 1",
          ]) {
            await refusedAfter(
              `UPDATE public.eve_model_policies SET ${moved} WHERE scope_type = 'platform' AND status = 'active'`,
              "55000",
              "eve_launch_target_mismatch",
            );
          }

          expect((await launchState(w.A)).records).toEqual([]);
          answer(await activate(w.opA, manifest, target));
        }));

      it("a stopped Eve can neither be activated nor have its canary completed, and one failed canary check stops completion", () =>
        inTx(db, async () => {
          const w = await world();
          const { target, manifest } = await readyManifest(w);

          const blockedWhile = async (
            stop: string,
            command: () => Promise<Answer>,
          ) => {
            await db.query("SAVEPOINT stopped");
            await db.query(
              `UPDATE public.eve_governance_state SET ${stop} WHERE id = 'global'`,
            );
            await expect(command(), stop).resolves.toMatchObject({
              ok: false,
              code: "55000",
              message: "eve_launch_blocked",
            });
            await db.query("ROLLBACK TO SAVEPOINT stopped");
          };

          for (const stop of [...LAUNCH_STOPS, "release_enabled = true"]) {
            await blockedWhile(stop, () => activate(w.opA, manifest, target));
          }

          const launch = readText(
            answer(await activate(w.opA, manifest, target)).launchId,
          );

          for (const stop of [...LAUNCH_STOPS, "release_enabled = false"]) {
            await blockedWhile(stop, () =>
              closeCanary(w.opA, launch, "completed"),
            );
          }

          await expect(
            closeCanary(w.opA, launch, "completed", {
              results: { budget_enforced: false },
            }),
          ).resolves.toMatchObject({
            ok: false,
            code: "55000",
            message: "eve_launch_not_ready",
          });
          expect(
            answer(await closeCanary(w.opA, launch, "completed")).status,
          ).toBe("completed");
        }));

      it("activation spends one fresh attestation of this deployment by this operator: another deployment, a stale, unknown or other operator's attestation is refused (55000) and release stays off", () =>
        inTx(db, async () => {
          const w = await world();
          const { target, manifest } = await readyManifest(w);
          const governed = await governance();
          const stale = await attest(w.opA, manifest.id, launchTarget(target));
          await db.query(
            "UPDATE private.eve_launch_runtime_attestations SET attested_at = now() - interval '6 minutes' WHERE id = $1",
            [stale],
          );

          const others = await attest(
            w.opA2,
            manifest.id,
            launchTarget(target),
          );

          for (const options of [
            {
              runtime: {
                ...launchTarget(target),
                deploymentId: "dpl-eve-c-next",
              },
            },
            { runtime: { ...launchTarget(target), revision: "a".repeat(40) } },
            { attestation: stale },
            { attestation: others },
            { attestation: randomUUID() },
          ] satisfies ActivateOptions[]) {
            await expect(
              activate(w.opA, manifest, target, options),
            ).resolves.toMatchObject({
              ok: false,
              code: "55000",
              message: "eve_launch_target_mismatch",
            });
          }

          await expect(governance()).resolves.toEqual(governed);
          expect((await launchState(w.A)).records).toEqual([]);

          const fresh = await attest(w.opA, manifest.id, launchTarget(target));
          expect(
            answer(
              await activate(w.opA, manifest, target, { attestation: fresh }),
            ),
          ).toEqual({
            launchId: expectedLaunchId,
            stateVersion: governed.version + 1,
          });

          const audit = readRow(
            (await launchState(w.A)).audit.find(
              (row) => row.action === "launch.activated",
            ),
          );

          expect(JSON.parse(readText(audit.evidence_summary))).toMatchObject({
            deploymentId: "dpl-eve-c",
            attestationId: fresh,
          });
          expect(
            (
              await db.query(
                "SELECT consumed_at IS NOT NULL AS consumed FROM private.eve_launch_runtime_attestations WHERE id=$1",
                [fresh],
              )
            ).rows,
          ).toEqual([{ consumed: true }]);
        }));

      it(
        "refuses an attestation that expires while activation waits for governance",
        () =>
          inTx(db, async () => {
            const w = await world();
            const { manifest, target } = await readyManifest(w);
            const id = await attest(w.opA, manifest.id, launchTarget(target));
            const before = await launchState(w.A);
            const governed = await governance();

            const waiter = readInteger(
              readRow(
                (await db.query("SELECT pg_backend_pid() AS pid")).rows[0],
              ).pid,
            );

            const locker = new Client({ connectionString: ADMIN_URL });
            await locker.connect();
            let pending: Promise<Answer> | undefined;

            try {
              await locker.query("BEGIN");
              await locker.query("SET LOCAL lock_timeout = '5s'");

              const held = await locker.query(
                "SELECT pg_backend_pid() AS pid FROM public.eve_governance_state WHERE id='global' FOR KEY SHARE",
              );

              expect(held.rowCount).toBe(1);

              const deadline = readRow(
                (
                  await db.query(
                    `UPDATE private.eve_launch_runtime_attestations
                 SET attested_at = clock_timestamp() - interval '5 minutes' + interval '12 seconds'
               WHERE id=$1 RETURNING (attested_at + interval '5 minutes')::text AS expires`,
                    [id],
                  )
                ).rows[0],
              ).expires;

              pending = activate(w.opA, manifest, target, { attestation: id });
              await waitsOn(
                locker,
                waiter,
                readInteger(readRow(held.rows[0]).pid),
              );
              expect(
                (
                  await locker.query(
                    "SELECT clock_timestamp() < $1::timestamptz AS fresh",
                    [deadline],
                  )
                ).rows,
              ).toEqual([{ fresh: true }]);
              await locker.query("SELECT pg_sleep_until($1::timestamptz)", [
                deadline,
              ]);
            } finally {
              await locker.end();

              if (pending) {
                await pending;
              }
            }

            await expect(pending).resolves.toMatchObject({
              ok: false,
              code: "55000",
              message: "eve_launch_target_mismatch",
            });
            expect(
              (
                await db.query(
                  "SELECT consumed_at FROM private.eve_launch_runtime_attestations WHERE id=$1",
                  [id],
                )
              ).rows,
            ).toEqual([{ consumed_at: null }]);
            await expect(launchState(w.A)).resolves.toEqual(before);
            await expect(governance()).resolves.toEqual(governed);
          }),
        30_000,
      );

      it("writes one current instant for a fresh activation and starts its full canary window there", () =>
        inTx(db, async () => {
          const w = await world();
          const { manifest, target } = await readyManifest(w);
          const fresh = await attest(w.opA, manifest.id, launchTarget(target));

          const boundary = readRow(
            (await db.query("SELECT clock_timestamp()::text AS t")).rows[0],
          ).t;

          const { launchId } = answer(
            await activate(w.opA, manifest, target, { attestation: fresh }),
          );

          const times = await db.query(
            `SELECT a.consumed_at >= $3::timestamptz AS current,
                     a.consumed_at = g.updated_at AND a.consumed_at = l.activated_at
                       AND a.consumed_at = l.created_at AND a.consumed_at = e.created_at AS same_instant,
                     l.canary_deadline = a.consumed_at + interval '15 minutes' AS full_window
               FROM private.eve_launch_runtime_attestations a
               JOIN public.eve_launch_records l ON l.manifest_id = a.manifest_id
               JOIN public.eve_audit_events e ON e.id = l.activation_audit_id
               CROSS JOIN public.eve_governance_state g
              WHERE a.id = $1 AND l.id = $2 AND g.id = 'global'`,
            [fresh, launchId, boundary],
          );

          expect(times.rows).toEqual([
            { current: true, same_instant: true, full_window: true },
          ]);
        }));

      it(
        "refuses a completed canary close when the deadline passes while waiting on governance, while failed close stays allowed",
        () =>
          inTx(db, async () => {
            const w = await world();
            await readyGovernance();
            await grantRow(w.A, w.opA.user, "release.activate");

            const { launch: launchId } = await storedLaunch(
              w.A,
              w.opA.user,
              "open",
            );

            const waiter = readInteger(
              readRow(
                (await db.query("SELECT pg_backend_pid() AS pid")).rows[0],
              ).pid,
            );

            const locker = new Client({ connectionString: ADMIN_URL });
            await locker.connect();
            let pending: Promise<Answer> | undefined;

            try {
              await locker.query("BEGIN");
              await locker.query("SET LOCAL lock_timeout = '5s'");

              const held = await locker.query(
                "SELECT pg_backend_pid() AS pid FROM public.eve_governance_state WHERE id='global' FOR KEY SHARE",
              );

              expect(held.rowCount).toBe(1);

              const deadline = readRow(
                (
                  await db.query(
                    `UPDATE public.eve_launch_records
                      SET canary_deadline = clock_timestamp() + interval '3 seconds'
                    WHERE id = $1 RETURNING canary_deadline::text AS deadline`,
                    [launchId],
                  )
                ).rows[0],
              ).deadline;

              pending = closeCanary(w.opA, launchId, "completed");
              await waitsOn(
                locker,
                waiter,
                readInteger(readRow(held.rows[0]).pid),
              );
              expect(
                (
                  await locker.query(
                    "SELECT clock_timestamp() < $1::timestamptz AS before_deadline",
                    [deadline],
                  )
                ).rows,
              ).toEqual([{ before_deadline: true }]);
              await locker.query(
                "SELECT pg_sleep_until($1::timestamptz + interval '100 milliseconds')",
                [deadline],
              );
            } finally {
              await locker.end();

              if (pending) {
                await pending;
              }
            }

            await expect(pending).resolves.toMatchObject({
              ok: false,
              code: "55000",
              message: "eve_launch_not_ready",
            });
            expect(
              (await launchState(w.A)).records.find((r) => r.id === launchId),
            ).toMatchObject({ status: "active" });
            expect(
              answer(await closeCanary(w.opA, launchId, "failed")),
            ).toMatchObject({
              launchId,
              status: "rolled_back",
            });
          }),
        30_000,
      );

      it("only the service key attests a runtime, and only a well-formed target", () =>
        inTx(db, async () => {
          const w = await world();
          const target = await readyGovernance();

          const call =
            "SELECT public.attest_eve_launch_runtime($1::uuid, $2::uuid, $3::uuid, $4::jsonb) AS r";

          const params = [
            w.A,
            randomUUID(),
            w.opA.user,
            JSON.stringify(launchTarget(target)),
          ];

          await expect(
            asCaller(db, w.opA, call, params),
          ).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
          await expect(
            asRoleInTx(db, "anon", call, params),
          ).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
          await expect(
            asService(call, [
              w.A,
              randomUUID(),
              w.opA.user,
              JSON.stringify({ ...launchTarget(target), extra: true }),
            ]),
          ).resolves.toMatchObject({
            ok: false,
            code: "22023",
            message: "invalid_eve_launch_runtime_attestation",
          });
        }));

      it("an evidence item that expired after the manifest was made stops activation, though the manifest has not expired", () =>
        inTx(db, async () => {
          const w = await world();
          const { target, manifest } = await readyManifest(w);

          const lapsed = eveLaunchStoredManifestDocumentSchema.parse(
            manifest.document,
          );

          evidenceItem(lapsed.composition[0]).evidence.expiresAt = new Date(
            Date.now() - 60_000,
          ).toISOString();
          await db.query(
            "UPDATE public.eve_launch_manifests SET document = $2::jsonb, content_hash = $3 WHERE id = $1",
            [
              manifest.id,
              JSON.stringify(lapsed),
              hashEveLaunchManifest(lapsed),
            ],
          );
          const governed = await governance();
          await expect(
            activate(
              w.opA,
              { ...manifest, content_hash: hashEveLaunchManifest(lapsed) },
              target,
            ),
          ).resolves.toMatchObject({
            ok: false,
            code: "55000",
            message: "eve_launch_not_ready",
          });
          await expect(governance()).resolves.toEqual(governed);
          expect((await launchState(w.A)).records).toEqual([]);
        }));

      it("a review summary or permission reason shaped like a compact web token is refused (22023), with no review, grant or audit row", () =>
        inTx(db, async () => {
          const { A, adminA, opA, opA2 } = await world();
          const target = await readyGovernance();
          const manifest = answer(await createManifest(adminA, target));
          await grantRow(A, opA.user, "release.review");
          const before = await launchState(A);

          for (const refused of [
            await asOperator(
              opA,
              "SELECT public.review_eve_launch_manifest($1::uuid, 'release', 'approved', $2) AS r",
              [manifest.id, compactToken()],
            ),
            await asOperator(
              opA,
              "SELECT public.grant_eve_launch_permission($1::uuid, 'release.review', true, $2) AS r",
              [opA2.user, `Reviewer ${compactToken()}`],
            ),
          ]) {
            expect(refused).toMatchObject({ ok: false, code: "22023" });
          }

          await expect(launchState(A)).resolves.toEqual(before);
        }));

      it("an operator whose staff session has ended is refused with the hint SESSION_EXPIRED, writing nothing", () =>
        inTx(db, async () => {
          const { A, adminA, opA } = await world();
          const target = await readyGovernance();
          const manifest = answer(await createManifest(adminA, target));
          await grantRow(A, opA.user, "release.review");
          const before = await launchState(A);
          const ctx = await humanContext(db, opA);
          await endSessions(db, opA);
          await db.query(
            `SELECT set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', $2, true),
                    set_config('app.current_tenant_id', '', true)`,
            [
              JSON.stringify({ ...JSON.parse(ctx.claims), aal: "aal2" }),
              ctx.headers,
            ],
          );
          await db.query("SET LOCAL ROLE authenticated");
          await db.query("SAVEPOINT ended_session");

          let refusal: ReturnType<typeof readRow> | null;

          try {
            await db.query(
              "SELECT public.review_eve_launch_manifest($1::uuid, 'release', 'approved', 'Evidence verified.') AS r",
              [manifest.id],
            );
            refusal = null;
          } catch (error) {
            refusal = readRow(error);
          }

          await db.query("ROLLBACK TO SAVEPOINT ended_session");
          await db.query("RESET ROLE");
          expect(refusal).toMatchObject({
            code: "42501",
            hint: "SESSION_EXPIRED",
          });
          await expect(launchState(A)).resolves.toEqual(before);
        }));
    });

    describe("the worker commands act in the organization of the stored row", () => {
      it("the watchdog lists B's due launch and its command enters B: the launch is rolled back, emergency off is engaged and the audit row names B", () =>
        inTx(db, async () => {
          const { A, B, opB } = await world();
          const { manifest, launch } = await storedLaunch(B, opB.user, "due");
          const beforeA = await launchState(A);

          const due = await asService(
            "SELECT id, tenant_id FROM public.due_eve_launch_canaries(20)",
          );

          expect(due).toMatchObject({
            ok: true,
            rows: [{ id: launch, tenant_id: B }],
          });
          await expect(
            asService(
              "SELECT tenant_guard.expire_eve_launch_canary($1::uuid, $2::uuid) AS r",
              [A, launch],
            ),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          expect(
            answer(
              await asService(
                "SELECT public.expire_eve_launch_canary($1::uuid) AS r",
                [launch],
              ),
            ),
          ).toEqual({ tenant_id: B, launch_id: launch, expired: true });

          await expect(governance()).resolves.toMatchObject({
            release_enabled: false,
            emergency_off: true,
          });
          const inB = await launchState(B);
          expect(inB.records).toEqual([
            expect.objectContaining({
              id: launch,
              status: "rolled_back",
              canary_results: { deadlineExpired: true },
            }),
          ]);
          expect(inB.manifests).toEqual([
            expect.objectContaining({ id: manifest, status: "rolled_back" }),
          ]);
          expect(
            inB.audit.filter((row) => row.action === "launch.canary_expired"),
          ).toEqual([
            expect.objectContaining({
              tenant_id: B,
              actor_id: "eve-launch-watchdog",
              identity_mode: "service",
              initiator_id: launch,
            }),
          ]);
          await expect(launchState(A)).resolves.toEqual(beforeA);

          expect(
            answer(
              await asService(
                "SELECT public.expire_eve_launch_canary($1::uuid) AS r",
                [launch],
              ),
            ),
          ).toEqual({ tenant_id: B, launch_id: launch, expired: false });
          expect(
            answer(
              await asService(
                "SELECT public.expire_eve_launch_canary($1::uuid) AS r",
                [randomUUID()],
              ),
            ),
          ).toMatchObject({ outcome: "unknown_anchor" });
        }));

      it("a launch whose canary window is open is neither listed nor expired", () =>
        inTx(db, async () => {
          const { B, opB } = await world();
          const { launch } = await storedLaunch(B, opB.user, "open");
          expect(
            (
              await asService(
                "SELECT id FROM public.due_eve_launch_canaries(20)",
              )
            ).rows,
          ).toEqual([]);
          expect(
            answer(
              await asService(
                "SELECT public.expire_eve_launch_canary($1::uuid) AS r",
                [launch],
              ),
            ),
          ).toEqual({ tenant_id: B, launch_id: launch, expired: false });
          await expect(governance()).resolves.toMatchObject({
            release_enabled: true,
          });
        }));

      it("returns busy while the category hold lock is occupied, even for an already protected launch", () =>
        inTx(db, async () => {
          const { A, opA, adminA } = await world();
          const { manifest, launch } = await storedLaunch(A, opA.user, "open");
          await db.query(
            "INSERT INTO public.eve_retention_holds (tenant_id, hold_type, scope_type, target_id, reason, set_by_profile_id) VALUES ($1, 'legal', 'category', 'launch_manifest', 'Fixture hold', $2)",
            [A, adminA.user],
          );
          const lock = new Client({ connectionString: ADMIN_URL });
          await lock.connect();

          const expire = () =>
            asService(
              "SELECT public.expire_eve_launch_manifest($1::uuid) AS r",
              [manifest],
            );

          try {
            await lock.query("BEGIN");
            await lock.query(
              "SELECT pg_advisory_xact_lock(hashtextextended('eve_retention:record_hold_expiry', 0))",
            );
            expect(answer(await expire())).toEqual({
              tenant_id: A,
              manifest_id: manifest,
              removed: false,
              busy: true,
            });
          } finally {
            await lock.end();
          }

          expect(answer(await expire())).toEqual({
            tenant_id: A,
            manifest_id: manifest,
            removed: false,
          });
          expect((await launchState(A)).records.map((row) => row.id)).toEqual([
            launch,
          ]);
        }));

      it("skips a locked expired manifest, removes the next and lists the first for retry", async () => {
        const replay = new Replay(ADMIN_URL, true);

        try {
          await replay.build();
          const setup = await replay.db();
          const tenant = await eveOrg(setup, "busy");
          const { user } = await caller(setup, tenant, "admin");
          const busy = await expiredManifest(tenant, user, setup);
          const free = await expiredManifest(tenant, user, setup);
          const locker = new Client({ connectionString: replay.url });
          await locker.connect();

          try {
            await locker.query("BEGIN");
            expect(
              (
                await locker.query(
                  "SELECT id FROM public.eve_launch_manifests WHERE id=$1 FOR UPDATE",
                  [busy],
                )
              ).rowCount,
            ).toBe(1);
            await inTx(setup, async () => {
              await setup.query("SET LOCAL lock_timeout='3s'");
              await setup.query(
                `SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true), set_config('request.jwt.claim.role', 'service_role', true)`,
              );

              const expire = (id: string) =>
                asRoleInTx(
                  setup,
                  "service_role",
                  "SELECT public.expire_eve_launch_manifest($1::uuid) AS r",
                  [id],
                );

              expect(answer(await expire(busy))).toEqual({
                tenant_id: tenant,
                manifest_id: busy,
                removed: false,
                busy: true,
              });
              expect(answer(await expire(free))).toEqual({
                tenant_id: tenant,
                manifest_id: free,
                removed: true,
              });
              expect(
                (
                  await setup.query(
                    "SELECT id FROM public.expired_eve_launch_manifests(10) WHERE tenant_id=$1",
                    [tenant],
                  )
                ).rows,
              ).toEqual([{ id: busy }]);
            });
          } finally {
            await locker.end();
          }
        } finally {
          await replay.close();
        }
      }, 900_000);

      it("A's held launch-manifest category protects only A's manifests: B's expired manifest is listed and removed, A's is neither", () =>
        inTx(db, async () => {
          const { A, B, adminA, adminB } = await world();
          const inA = await expiredManifest(A, adminA.user);
          const inB = await expiredManifest(B, adminB.user);
          await db.query(
            `INSERT INTO public.eve_retention_holds (tenant_id, hold_type, scope_type, target_id, reason, set_by_profile_id)
             VALUES ($1, 'legal', 'category', 'launch_manifest', 'Fixture hold', $2)`,
            [A, adminA.user],
          );

          const listed = await asService(
            "SELECT id, tenant_id FROM public.expired_eve_launch_manifests(1000)",
          );

          expect(listed.rows).toContainEqual({ id: inB, tenant_id: B });
          expect(listed.rows.map((r) => r.id)).not.toContain(inA);

          expect(
            answer(
              await asService(
                "SELECT public.expire_eve_launch_manifest($1::uuid) AS r",
                [inA],
              ),
            ),
          ).toEqual({ tenant_id: A, manifest_id: inA, removed: false });
          expect(
            answer(
              await asService(
                "SELECT public.expire_eve_launch_manifest($1::uuid) AS r",
                [inB],
              ),
            ),
          ).toEqual({ tenant_id: B, manifest_id: inB, removed: true });
          expect((await launchState(A)).manifests.map((m) => m.id)).toEqual([
            inA,
          ]);
          expect((await launchState(B)).manifests).toEqual([]);
        }));

      it("a manifest removed meanwhile answers gone, and another organization's manifest is still refused (42501)", () =>
        inTx(db, async () => {
          const { A, B, adminB } = await world();
          const inB = await expiredManifest(B, adminB.user);
          const gone = randomUUID();
          expect(
            answer(
              await asService(
                "SELECT tenant_guard.expire_eve_launch_manifest($1::uuid, $2::uuid) AS r",
                [A, gone],
              ),
            ),
          ).toEqual({
            tenant_id: A,
            manifest_id: gone,
            removed: false,
            gone: true,
          });
          await expect(
            asService(
              "SELECT tenant_guard.expire_eve_launch_manifest($1::uuid, $2::uuid) AS r",
              [A, inB],
            ),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          expect((await launchState(B)).manifests.map((m) => m.id)).toEqual([
            inB,
          ]);
        }));
    });

    describe("the older build, between the migration and the deploy", () => {
      const oldSafety = (
        tenant: string,
        who: Caller,
        role: string,
        mode: string,
        version: number,
      ) =>
        asService(
          `SELECT public.set_eve_release_safety_control($1::uuid, $2, $3::bigint,
             'Incident drill', gen_random_uuid(), $4::text, $4::uuid, $5,
             'authenticated_admin', $4::text) AS r`,
          [tenant, mode, version, who.user, role],
        );

      it("refuses the old administrator emergency off without changing governance, and preserves the M-6 operator stop", () =>
        inTx(db, async () => {
          const { A, B, adminA, opB } = await world();
          const { launch } = await storedLaunch(B, opB.user, "open");
          const before = await governance();

          const launchBefore = await launchState(B);
          await expect(
            oldSafety(A, adminA, "admin", "emergency_off", before.version),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await expect(governance()).resolves.toEqual(before);
          await expect(launchState(B)).resolves.toEqual(launchBefore);
          expect((await launchState(A)).audit).toEqual([]);
          expect(
            answer(
              await oldSafety(
                B,
                opB,
                "super_admin",
                "emergency_off",
                before.version,
              ),
            ),
          ).toEqual({ stateVersion: before.version + 1 });
          await expect(governance()).resolves.toMatchObject({
            release_enabled: false,
            emergency_off: true,
          });
          expect((await launchState(B)).records).toEqual([
            expect.objectContaining({ id: launch, status: "rolled_back" }),
          ]);
          expect((await launchState(B)).audit).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                action: "launch.safety_control",
                actor_profile_id: opB.user,
              }),
            ]),
          );
        }));

      it("still disables release through the service key, but no longer clears emergency off", () =>
        inTx(db, async () => {
          const { A, opA } = await world();
          await db.query(
            "UPDATE public.eve_governance_state SET emergency_off = true, state_version = state_version + 1 WHERE id = 'global'",
          );
          const before = await governance();
          await expect(
            oldSafety(A, opA, "super_admin", "clear_emergency", before.version),
          ).resolves.toMatchObject({
            ok: false,
            message: "invalid_eve_release_safety_control",
          });
          await expect(governance()).resolves.toEqual(before);
          answer(
            await oldSafety(A, opA, "super_admin", "disable", before.version),
          );
          await expect(governance()).resolves.toMatchObject({
            version: before.version + 1,
            release_enabled: false,
            emergency_off: true,
          });
        }));

      it("still expires a due canary through the service key", () =>
        inTx(db, async () => {
          const { B, opB } = await world();
          const { launch } = await storedLaunch(B, opB.user, "due");
          expect(
            (
              await asService(
                "SELECT public.expire_eve_launch_canaries() AS expired",
              )
            ).rows,
          ).toEqual([{ expired: 1 }]);
          expect((await launchState(B)).records).toEqual([
            expect.objectContaining({ id: launch, status: "rolled_back" }),
          ]);
          await expect(governance()).resolves.toMatchObject({
            emergency_off: true,
          });
        }));
    });

    describe("the budget emergency grant is a human command on the caller's session", () => {
      const EXPIRES_AT = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const expiresAt = () => EXPIRES_AT;

      const budgetGrant = (
        who: Caller,
        id: string,
        requests = 1,
        options: Options = {},
      ) =>
        asCaller(
          db,
          who,
          `SELECT public.apply_eve_budget_emergency_override($1::uuid, 'expensive_feature',
             'policy-tracer', $2::bigint, 0, 0, 0, $3::timestamptz, 'One-hour emergency allowance.') AS r`,
          [id, requests, expiresAt()],
          options.headers ?? null,
        );

      const permit = (tenant: string, who: Caller) =>
        db.query(
          "INSERT INTO public.eve_policy_permission_grants (tenant_id, profile_id, granted_by_profile_id, permission) VALUES ($1, $2, $2, 'budget.emergency_override')",
          [tenant, who.user],
        );

      async function budgetState(tenant: string) {
        const rows = async (sql: string) =>
          readRows((await db.query(sql, [tenant])).rows).map((r) =>
            readRow(r.row),
          );

        return {
          grants: await rows(
            "SELECT to_jsonb(o) AS row FROM public.eve_budget_emergency_overrides AS o WHERE o.tenant_id = $1 ORDER BY o.id",
          ),
          decisions: await rows(
            "SELECT to_jsonb(d) AS row FROM public.eve_policy_decisions AS d WHERE d.tenant_id = $1 AND d.action_id = 'budget.emergency_override' ORDER BY d.id",
          ),
          audit: await rows(
            "SELECT to_jsonb(e) AS row FROM public.eve_audit_events AS e WHERE e.tenant_id = $1 AND e.action = 'budget.emergency_override' ORDER BY e.id",
          ),
        };
      }

      it("A's permitted administrator applies one identity sent twice once, with one decision and one audit row in A, and both answers name it", () =>
        inTx(db, async () => {
          const { A, B, adminA } = await world();
          await permit(A, adminA);
          const beforeB = await budgetState(B);
          const id = randomUUID();

          expect(answer(await budgetGrant(adminA, id))).toEqual({
            overrideId: id,
          });
          expect(answer(await budgetGrant(adminA, id))).toEqual({
            overrideId: id,
          });
          const after = await budgetState(A);
          expect(after.grants).toEqual([
            expect.objectContaining({
              id,
              tenant_id: A,
              created_by_profile_id: adminA.user,
            }),
          ]);
          expect(after.decisions).toEqual([
            expect.objectContaining({
              tenant_id: A,
              actor_profile_id: adminA.user,
              decision: "override",
            }),
          ]);
          expect(after.audit).toEqual([
            expect.objectContaining({
              tenant_id: A,
              actor_id: adminA.user,
              actor_profile_id: adminA.user,
              actor_role: "admin",
              initiator_type: "authenticated_admin",
            }),
          ]);
          expect(
            JSON.parse(readText(readRow(after.audit[0]).evidence_summary)),
          ).toMatchObject({
            overrideId: id,
            justification: "One-hour emergency allowance.",
          });
          await expect(budgetState(B)).resolves.toEqual(beforeB);
        }));

      it("an identity B already used is refused in A as reused, and nothing changes in A or B", () =>
        inTx(db, async () => {
          const { A, B, adminA, adminB } = await world();
          await permit(A, adminA);
          await permit(B, adminB);
          const id = randomUUID();
          answer(await budgetGrant(adminB, id));
          const beforeA = await budgetState(A);
          const beforeB = await budgetState(B);

          await expect(budgetGrant(adminA, id)).resolves.toMatchObject({
            ok: false,
            message: "eve_budget_override_identity_reused",
          });
          await expect(budgetState(A)).resolves.toEqual(beforeA);
          await expect(budgetState(B)).resolves.toEqual(beforeB);
        }));

      it("the same identity sent again with other contents is refused as reused", () =>
        inTx(db, async () => {
          const { A, adminA } = await world();
          await permit(A, adminA);
          const id = randomUUID();
          answer(await budgetGrant(adminA, id));
          const before = await budgetState(A);
          await expect(budgetGrant(adminA, id, 2)).resolves.toMatchObject({
            ok: false,
            message: "eve_budget_override_identity_reused",
          });
          await expect(budgetState(A)).resolves.toEqual(before);
        }));

      it.each([
        ["an administrator without the permission", "unpermitted"],
        ["permitted staff without the flag", "staff"],
        ["a permitted donor", "donor"],
        ["a permitted, revoked administrator", "revoked"],
        ["a request naming B", "elsewhere"],
      ] as const)("refuses %s with nothing written", (_label, kind) =>
        inTx(db, async () => {
          const { A, B, adminA } = await world();
          let who: Caller = adminA;
          let options: Options = {};

          if (kind === "staff" || kind === "donor") {
            who = await caller(db, A, kind);
          }

          if (kind !== "unpermitted") {
            await permit(A, who);
          }

          if (kind === "revoked") {
            await revoke(db, adminA);
          }

          if (kind === "elsewhere") {
            options = {
              headers: {
                "x-asym-tenant": B,
                "x-asym-assignment": adminA.assignment,
              },
            };
          }

          const beforeA = await budgetState(A);
          const beforeB = await budgetState(B);
          await expect(
            budgetGrant(who, randomUUID(), 1, options),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await expect(budgetState(A)).resolves.toEqual(beforeA);
          await expect(budgetState(B)).resolves.toEqual(beforeB);
        }),
      );

      const rawGrant = (
        who: Caller,
        id: string,
        subject: string,
        expires: string,
        reason: string,
      ) =>
        asCaller(
          db,
          who,
          `SELECT public.apply_eve_budget_emergency_override($1::uuid, 'expensive_feature',
             $2, 1, 0, 0, 0, $3::timestamptz, $4) AS r`,
          [id, subject, expires, reason],
        );

      it("an identity already used is answered as reused before its scope and limits are checked, in A and from B, and nothing changes", () =>
        inTx(db, async () => {
          const { A, B, adminA, adminB } = await world();
          await permit(A, adminA);
          await permit(B, adminB);
          const mine = randomUUID();
          const theirs = randomUUID();
          answer(await budgetGrant(adminA, mine));
          answer(await budgetGrant(adminB, theirs));
          const beforeA = await budgetState(A);
          const beforeB = await budgetState(B);
          const past = new Date(Date.now() - 3_600_000).toISOString();

          for (const reused of [
            await rawGrant(
              adminA,
              mine,
              "no-such-subject",
              expiresAt(),
              "Retry.",
            ),
            await rawGrant(adminA, mine, "policy-tracer", past, "Retry."),
            await rawGrant(
              adminA,
              theirs,
              "no-such-subject",
              expiresAt(),
              "Retry.",
            ),
            await rawGrant(adminA, theirs, "policy-tracer", past, "Retry."),
          ]) {
            expect(reused).toMatchObject({
              ok: false,
              code: "23505",
              message: "eve_budget_override_identity_reused",
            });
          }

          await expect(budgetState(A)).resolves.toEqual(beforeA);
          await expect(budgetState(B)).resolves.toEqual(beforeB);
        }));

      it("a reason shaped like a compact web token is refused (22023), and no grant, decision or audit row is written", () =>
        inTx(db, async () => {
          const { A, adminA } = await world();
          await permit(A, adminA);
          const before = await budgetState(A);
          await expect(
            rawGrant(
              adminA,
              randomUUID(),
              "policy-tracer",
              expiresAt(),
              `Approved by ${compactToken()}`,
            ),
          ).resolves.toMatchObject({
            ok: false,
            code: "22023",
            message: "invalid_eve_budget_emergency_override",
          });
          await expect(budgetState(A)).resolves.toEqual(before);
        }));

      it("serializes concurrent budget override grants on the same identity before validating scope or writing", async () => {
        const A = await eveOrg(db, "Budget concurrent");
        const adminA = await verifiedOperator(db, A);
        await permit(A, adminA);
        await humanContext(db, adminA);
        const first = new Client({ connectionString: ADMIN_URL });
        const second = new Client({ connectionString: ADMIN_URL });
        await first.connect();
        await second.connect();
        const exp = expiresAt();
        const conflictId = randomUUID();
        const retryId = randomUUID();

        async function cleanup() {
          await db.query(
            "DELETE FROM authz.platform_operators WHERE user_id = $1",
            [adminA.user],
          );
          await removeTenantsAndLogins(db, {
            tenants: [A],
            users: [adminA.user],
          });
        }

        try {
          const firstPid = readInteger(
            readRow(
              (await first.query("SELECT pg_backend_pid() AS pid")).rows[0],
            ).pid,
          );

          const secondPid = readInteger(
            readRow(
              (await second.query("SELECT pg_backend_pid() AS pid")).rows[0],
            ).pid,
          );

          await first.query("BEGIN");

          const firstGrant = await asCaller(
            first,
            adminA,
            `SELECT public.apply_eve_budget_emergency_override($1::uuid, 'expensive_feature',
                 'policy-tracer', 1, 0, 0, 0, $2::timestamptz, 'One-hour emergency allowance.') AS r`,
            [conflictId, exp],
          );

          expect(answer(firstGrant)).toEqual({ overrideId: conflictId });

          await second.query("BEGIN");
          await second.query("SET LOCAL lock_timeout = '5s'");

          const conflictPending = asCaller(
            second,
            adminA,
            `SELECT public.apply_eve_budget_emergency_override($1::uuid, 'expensive_feature',
                 'no-such-subject', 1, 0, 0, 0, $2::timestamptz, 'Retry.') AS r`,
            [conflictId, exp],
          );

          const conflictRace = await Promise.race([
            conflictPending.then(() => "settled" as const),
            waitsOn(db, secondPid, firstPid).then(() => "blocked" as const),
          ]);

          await first.query("COMMIT");
          const conflictResult = await conflictPending;
          await second.query("ROLLBACK");
          expect(conflictRace).toBe("blocked");
          expect(conflictResult).toMatchObject({
            ok: false,
            code: "23505",
            message: "eve_budget_override_identity_reused",
          });

          await first.query("BEGIN");

          const retryFirst = await asCaller(
            first,
            adminA,
            `SELECT public.apply_eve_budget_emergency_override($1::uuid, 'expensive_feature',
                 'policy-tracer', 1, 0, 0, 0, $2::timestamptz, 'One-hour emergency allowance.') AS r`,
            [retryId, exp],
          );

          expect(answer(retryFirst)).toEqual({ overrideId: retryId });

          await second.query("BEGIN");
          await second.query("SET LOCAL lock_timeout = '5s'");

          const retryPending = asCaller(
            second,
            adminA,
            `SELECT public.apply_eve_budget_emergency_override($1::uuid, 'expensive_feature',
                 'policy-tracer', 1, 0, 0, 0, $2::timestamptz, 'One-hour emergency allowance.') AS r`,
            [retryId, exp],
          );

          const retryRace = await Promise.race([
            retryPending.then(() => "settled" as const),
            waitsOn(db, secondPid, firstPid).then(() => "blocked" as const),
          ]);

          await first.query("COMMIT");
          const retryResult = await retryPending;
          await second.query("COMMIT");
          expect(retryRace).toBe("blocked");
          expect(answer(retryResult)).toEqual({ overrideId: retryId });

          const state = await budgetState(A);
          expect(state.grants.filter((row) => row.id === retryId)).toHaveLength(
            1,
          );
          expect(
            state.decisions.filter((row) => row.tenant_id === A),
          ).toHaveLength(2);
          expect(state.audit.filter((row) => row.tenant_id === A)).toHaveLength(
            2,
          );
        } finally {
          await first.query("ROLLBACK").catch(() => undefined);
          await second.query("ROLLBACK").catch(() => undefined);
          await first.end();
          await second.end();
          await cleanup();
        }
      }, 30_000);
    });

    describe("the service key", () => {
      const LAUNCH_TABLES = [
        "eve_launch_manifests",
        "eve_launch_permission_grants",
        "eve_launch_records",
        "eve_launch_reviews",
      ];

      it("writes none of the four launch tables, still reads them, and runs no new command or helper", () =>
        inTx(db, async () => {
          const { A, B, opB } = await world();
          const { manifest, launch } = await storedLaunch(B, opB.user, "open");

          for (const sql of [
            `UPDATE public.eve_launch_manifests SET status = 'rolled_back' WHERE id = '${manifest}'`,
            `DELETE FROM public.eve_launch_manifests WHERE id = '${manifest}'`,
            `UPDATE public.eve_launch_records SET status = 'rolled_back', closed_at = now() WHERE id = '${launch}'`,
            `DELETE FROM public.eve_launch_records WHERE id = '${launch}'`,
            `INSERT INTO public.eve_launch_permission_grants (tenant_id, profile_id, permission, granted_by_profile_id, reason) VALUES ('${B}', '${opB.user}', 'release.review', '${opB.user}', 'x')`,
            `UPDATE public.eve_launch_permission_grants SET is_active = true WHERE tenant_id = '${B}'`,
            `UPDATE public.eve_launch_reviews SET decision = 'approved' WHERE tenant_id = '${B}'`,
            `DELETE FROM public.eve_launch_reviews WHERE tenant_id = '${B}'`,
          ]) {
            await expect(
              asRoleInTx(db, "service_role", sql),
              sql,
            ).resolves.toMatchObject({ ok: false, code: "42501" });
          }

          for (const table of LAUNCH_TABLES) {
            await expect(
              asRoleInTx(
                db,
                "service_role",
                `SELECT count(*) FROM public.${table}`,
              ),
              table,
            ).resolves.toMatchObject({ ok: true });
          }

          for (const call of [
            `SELECT public.create_eve_launch_manifest('${randomUUID()}', '{}', '${"a".repeat(64)}')`,
            "SELECT public.engage_eve_emergency_off(1, 'x')",
            "SELECT public.set_eve_release_control('disable', 1, 'x')",
            `SELECT public.grant_eve_launch_permission('${opB.user}', 'release.review', true, 'x')`,
            `SELECT public.review_eve_launch_manifest('${manifest}', 'release', 'approved', 'x')`,
            `SELECT public.close_eve_launch_canary('${launch}', 'failed', '{}', 'x')`,
            `SELECT public.apply_eve_budget_emergency_override('${randomUUID()}', 'expensive_feature', 'policy-tracer', 1, 0, 0, 0, now() + interval '1 hour', 'x')`,
            `SELECT tenant_guard.create_eve_launch_manifest('${A}', '${randomUUID()}', '{}', '${"a".repeat(64)}')`,
            "SELECT private.eve_launch_manifest_check('{}', now())",
            "SELECT private.eve_launch_value_ok('target', '{}')",
            "SELECT private.eve_launch_canonical('manifest', '{}')",
            `SELECT private.eve_launch_manifest_tenant('${manifest}')`,
            `SELECT private.try_lock_eve_launch_manifest('${B}', '${manifest}')`,
            `SELECT private.eve_budget_override_identity_used('${randomUUID()}')`,
            "SELECT count(*) FROM private.eve_launch_runtime_attestations",
            `SELECT tenant_guard.engage_eve_emergency_off('${A}', 1, 'x')`,
            `SELECT platform.set_eve_release_control('${A}', 'disable', 1, 'x')`,
            `SELECT private.eve_release_stop('${A}', 'emergency_off', 1, 'x', 'x', NULL, 'admin', NULL)`,
          ]) {
            for (const roleName of ["service_role", "anon"] as const) {
              await expect(
                asRoleInTx(db, roleName, call),
                `${roleName}: ${call}`,
              ).resolves.toMatchObject({ ok: false, code: "42501" });
            }
          }
        }));

      it("has lost the old launch functions and the old budget grant, and keeps only what the older build calls to stop Eve", async () => {
        const present = async (signature: string) =>
          readBoolean(
            readRow(
              (
                await db.query(
                  "SELECT to_regprocedure($1) IS NOT NULL AS present",
                  [signature],
                )
              ).rows[0],
            ).present,
          );

        for (const gone of [
          "public.create_eve_launch_manifest(uuid, uuid, jsonb, jsonb, text, uuid, text, uuid, text, text, text)",
          "public.grant_eve_launch_permission(uuid, uuid, text, boolean, text, uuid, text, uuid, text, text, text)",
          "public.review_eve_launch_manifest(uuid, uuid, text, text, text, uuid, text, uuid, text, text, text)",
          "public.activate_eve_launch_manifest(uuid, uuid, text, text, text, text, text, bigint, text, text, bigint, text, uuid, text, uuid, text, text, text)",
          "public.close_eve_launch_canary(uuid, uuid, text, jsonb, text, uuid, text, uuid, text, text, text)",
          "public.expire_eve_launch_manifests(integer)",
          "public.has_eve_launch_permission(uuid, uuid, text)",
          "public.apply_eve_budget_emergency_override(uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid, text, uuid, text, uuid, text, text)",
          "public.create_eve_budget_emergency_override(text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid, text, uuid, text, uuid, text, text)",
          "public.create_eve_launch_manifest(uuid, jsonb, jsonb, text)",
          "public.activate_eve_launch_manifest(uuid, text, text, text, text, text, bigint, text, text, bigint, text)",
        ]) {
          await expect(present(gone), gone).resolves.toBe(false);
        }

        for (const kept of [
          "public.set_eve_release_safety_control(uuid, text, bigint, text, uuid, text, uuid, text, text, text)",
          "public.expire_eve_launch_canaries()",
          "public.assert_eve_launch_profile(uuid, uuid, text)",
        ]) {
          await expect(present(kept), kept).resolves.toBe(true);
        }
      });

      const SERVICE_KEY_TABLE_PRIVILEGES = `
        SELECT c.relname, array_agg(a.privilege_type ORDER BY a.privilege_type) AS privileges
          FROM pg_class AS c
          CROSS JOIN LATERAL aclexplode(c.relacl) AS a
         WHERE c.relnamespace = 'public'::regnamespace
           AND c.relname = ANY($1)
           AND a.grantee = 'service_role'::regrole
         GROUP BY c.relname
         ORDER BY c.relname`;

      const SERVICE_KEY_KEEPS = LAUNCH_TABLES.map((relname) => ({
        relname,
        privileges: ["SELECT"],
      }));

      it("holds SELECT alone on the four launch tables, here and on a database replayed with the hosted default privileges", async () => {
        expect(
          (await db.query(SERVICE_KEY_TABLE_PRIVILEGES, [LAUNCH_TABLES])).rows,
        ).toEqual(SERVICE_KEY_KEEPS);
        const hosted = new Replay(ADMIN_URL, true);

        try {
          await hosted.build();
          await expect(
            hosted.rows(SERVICE_KEY_TABLE_PRIVILEGES, [LAUNCH_TABLES]),
          ).resolves.toEqual(SERVICE_KEY_KEEPS);
        } finally {
          await hosted.close();
        }
      }, 900_000);
    });
  },
);
