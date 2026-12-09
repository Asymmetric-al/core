import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  scanEveSandboxCommand,
  scanEveSandboxWrite,
} from "../../../../packages/api/src/eve/sandbox/guardrails";
import {
  CEILING,
  runServiceRoleClientGate,
} from "../../../../scripts/verify/service-role-client-gate.mjs";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  asRoleInTx,
  attempt,
  caller,
  eveOrg,
  humanContext,
  inTx,
  onOperatorList,
  revoke,
  suspend,
  type Answer,
  type Caller,
} from "../issue-2681/eve-human-commands-harness";

const RETIRED_EXCEPTIONS = [
  "eve_action_approvals",
  "eve_admin_memory_entries",
  "eve_admin_memory_history",
  "eve_admin_memory_settings",
  "eve_ai_settings_grants",
  "eve_budget_usage_windows",
  "eve_engineering_monitor_configs",
  "eve_engineering_monitor_runs",
  "eve_launch_permission_grants",
  "eve_launch_reviews",
  "eve_model_policies",
  "eve_session_ownership",
  "eve_shared_context_claims",
  "eve_shared_context_conflicts",
  "eve_shared_context_resolutions",
] as const;

const KEPT_RUNTIME_WORKERS = [
  "packages/eve-runtime/agent/channels/github.ts",
  "packages/eve-runtime/src/launch/watchdog.ts",
  "packages/eve-runtime/src/monitors/sweep.ts",
  "packages/eve-runtime/src/notifications/sweep.ts",
] as const;

function profilesTenantIdReads(source: string): string[] {
  const names = new Set(["profiles"]);
  for (const match of source.matchAll(
    /(?<![\w$])"?profiles"?\s+(?:AS\s+)?"?(\w+)/gi,
  )) {
    names.add(match[1]!.toLowerCase());
  }
  return [...names]
    .filter((name) =>
      new RegExp(`(?<![\\w$])"?${name}"?\\s*\\.\\s*"?tenant_id\\b`, "i").test(
        source,
      ),
    )
    .sort();
}

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe("AL-2677 WP4b Wave 2B: guardrails and service-role allowlist", () => {
  it("keeps blocking leaked service-role key assignments in sandbox guardrails", () => {
    const keyName = ["SUPABASE", "SERVICE", "ROLE", "KEY"].join("_");
    const leaked = `${keyName}=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig`;
    const commandScan = scanEveSandboxCommand(`echo ${leaked}`);
    expect(
      commandScan.findings.some((f) => f.rule === "service_role_material"),
    ).toBe(true);
    const writeScan = scanEveSandboxWrite({
      path: "notes.txt",
      content: leaked,
    });
    expect(
      writeScan.findings.some((f) => f.rule === "service_role_material"),
    ).toBe(true);
  });

  it("retires all packages/api/src/eve allowlist sites and leaves at most four ruled eve-runtime workers with zero key sites", () => {
    const allowlist = JSON.parse(
      readFileSync("docs/security/service-role-client-allowlist.json", "utf8"),
    ) as {
      entries: Array<{ file: string; kind: string; count: number }>;
    };
    const eveApiEntries = allowlist.entries.filter((e) =>
      e.file.startsWith("packages/api/src/eve/"),
    );
    expect(eveApiEntries).toEqual([]);
    const eveApiCeiling = [...CEILING.keys()].filter((k) =>
      k.startsWith("packages/api/src/eve/"),
    );
    expect(eveApiCeiling).toEqual([]);

    const runtimeEntries = allowlist.entries.filter((e) =>
      e.file.startsWith("packages/eve-runtime/"),
    );
    expect(runtimeEntries.filter((e) => e.kind === "service_role_key")).toEqual(
      [],
    );
    expect(runtimeEntries.map((e) => e.file).sort()).toEqual(
      [...KEPT_RUNTIME_WORKERS].sort(),
    );
    for (const entry of runtimeEntries) {
      expect(entry.kind).toBe("admin_client");
      expect(entry.count).toBe(1);
    }

    const gate = runServiceRoleClientGate();
    expect(gate.failures).toEqual([]);
    expect(gate.ok).toBe(true);
  });

  it("removes all fifteen Eve tables from rls-deny-by-default-exceptions.json", () => {
    const exceptions = JSON.parse(
      readFileSync("docs/security/rls-deny-by-default-exceptions.json", "utf8"),
    ) as { entries: Array<{ table: string }> };
    const listed = new Set(exceptions.entries.map((e) => e.table));
    for (const table of RETIRED_EXCEPTIONS) {
      expect(listed.has(table), table).toBe(false);
    }
  });
});

describe.skipIf(!ADMIN_URL)(
  "AL-2677 WP4b Wave 2B: Assistant routes & runtime real-stack acceptance",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());
    afterAll(() => db.end());

    async function asOperator(
      who: Caller,
      sql: string,
      params: unknown[],
      aal = "aal2",
    ): Promise<Answer> {
      const ctx = await humanContext(db, who);
      const claims = JSON.stringify({
        ...(JSON.parse(ctx.claims) as Record<string, unknown>),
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

    it("gives all fifteen retired Eve tables explicit authenticated SELECT and tenant_guard_isolation policies", async () => {
      for (const table of RETIRED_EXCEPTIONS) {
        const policies = await db.query(
          `SELECT policyname, cmd, roles::text[] AS roles
             FROM pg_policies
            WHERE schemaname = 'public' AND tablename = $1`,
          [table],
        );
        expect(
          policies.rows.some(
            (p) =>
              p.policyname === "tenant_guard_isolation" &&
              (p.roles as string[]).includes("tenant_guard"),
          ),
          `${table} tenant_guard_isolation`,
        ).toBe(true);
        expect(
          policies.rows.some(
            (p) =>
              p.cmd === "SELECT" &&
              (p.roles as string[]).includes("authenticated"),
          ),
          `${table} authenticated SELECT policy`,
        ).toBe(true);
      }
    });

    it("Plan L968: two-tenant assistant isolation refuses cross-tenant reads and writes identically to the person", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave2B A");
        const B = await eveOrg(db, "Wave2B B");
        const adminA = await caller(db, A, "admin");
        const adminA2 = await caller(db, A, "admin");
        const adminB = await caller(db, B, "admin");

        const sessionA = `eve-session-${randomUUID()}`;
        const sessionB = `eve-session-${randomUUID()}`;

        const claimedA = await asCaller(
          db,
          adminA,
          "SELECT public.claim_eve_session_ownership_for_session($1::uuid, $2, 'authenticated_admin') AS r",
          [A, sessionA],
        );
        expect(claimedA.ok).toBe(true);
        const claimedB = await asCaller(
          db,
          adminB,
          "SELECT public.claim_eve_session_ownership_for_session($1::uuid, $2, 'authenticated_admin') AS r",
          [B, sessionB],
        );
        expect(claimedB.ok).toBe(true);

        const crossClaim = await asCaller(
          db,
          adminA,
          "SELECT public.claim_eve_session_ownership_for_session($1::uuid, $2, 'authenticated_admin') AS r",
          [B, `eve-forged-${randomUUID()}`],
        );
        expect(crossClaim.ok).toBe(false);
        expect(crossClaim.code).toBe("42501");

        const crossAssert = await asCaller(
          db,
          adminA,
          "SELECT public.assert_eve_session_ownership_for_session($1::uuid, $2) AS r",
          [A, sessionB],
        );
        expect(crossAssert.ok).toBe(false);
        expect(crossAssert.code).toBe("42501");

        const memA = await asCaller(
          db,
          adminA,
          "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'communication_preferences', 'Tone', 'Prefer brief summaries', 'manual', $2::uuid) AS id",
          [A, randomUUID()],
        );
        expect(memA.ok).toBe(true);
        const memB = await asCaller(
          db,
          adminB,
          "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'communication_preferences', 'B Secret', 'Tenant B note', 'manual', $2::uuid) AS id",
          [B, randomUUID()],
        );
        expect(memB.ok).toBe(true);
        const memBId = String(memB.rows[0]?.id);

        const crossMemWrite = await asCaller(
          db,
          adminA,
          "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'communication_preferences', 'Cross', 'Cross tenant', 'manual', $2::uuid) AS id",
          [B, randomUUID()],
        );
        expect(crossMemWrite.ok).toBe(false);
        expect(crossMemWrite.code).toBe("42501");

        const crossMemDelete = await asCaller(
          db,
          adminA,
          "SELECT public.delete_eve_admin_memory_entry($1::uuid, $2::uuid, 1, $3::uuid) AS ok",
          [A, memBId, randomUUID()],
        );
        expect(crossMemDelete.ok).toBe(false);

        const approvalB = await asCaller(
          db,
          adminB,
          "SELECT public.request_eve_policy_approval_for_session($1::uuid, 'engineering.github_operation.write', 'repo:b', $2::uuid) AS id",
          [B, randomUUID()],
        );
        expect(approvalB.ok).toBe(true);
        const approvalBId = String(approvalB.rows[0]?.id);

        const crossApprovalDecide = await asCaller(
          db,
          adminA,
          "SELECT public.decide_eve_policy_approval_for_session($1::uuid, $2::uuid, true, 'Cross decide', $3::uuid) AS ok",
          [A, approvalBId, randomUUID()],
        );
        expect(crossApprovalDecide.ok).toBe(false);

        const claimIdB = randomUUID();
        const sharedB = await asCaller(
          db,
          adminB,
          "SELECT public.append_eve_shared_context_claim_for_session($1::uuid, $2::jsonb, NULL::jsonb) AS r",
          [
            B,
            JSON.stringify({
              id: claimIdB,
              root_session_id: sessionB,
              session_id: sessionB,
              accountable_run_id: sessionB,
              writer_subagent_id: "code_reviewer",
              schema_version: 1,
              category: "fact",
              field_path: "repo.branch",
              value: { branch: "develop" },
              provenance: { source: "test" },
              confidence_bps: 9000,
              risk: "low",
              evidence: [],
              relationship: "asserts",
              related_claim_ids: [],
            }),
          ],
        );
        expect(sharedB.ok).toBe(true);

        await db.query(
          `INSERT INTO public.eve_engineering_monitor_configs
             (tenant_id, id, monitor_type, source_type, schedule, owner_key, repo_owner, repo_name,
              dedupe_window_seconds, freshness_window_seconds, policy_version, next_run_at)
           VALUES ($1, 'mon-b', 'ci_failure', 'schedule', '*/5 * * * *', 'platform', 'Asymmetric-al', 'core',
              3600, 3600, 1, now() - interval '1 minute')`,
          [B],
        );

        const readAsA = async (table: string) =>
          asCaller(
            db,
            adminA,
            `SELECT count(*)::int AS n FROM public.${table} WHERE tenant_id = $1::uuid`,
            [B],
          );
        for (const table of [
          "eve_admin_memory_entries",
          "eve_admin_memory_history",
          "eve_action_approvals",
          "eve_engineering_monitor_configs",
          "eve_session_ownership",
          "eve_shared_context_claims",
          "eve_audit_events",
        ]) {
          const res = await readAsA(table);
          expect(res.ok, table).toBe(true);
          expect(res.rows[0]?.n, table).toBe(0);
        }

        const otherAdminSameTenant = await asCaller(
          db,
          adminA2,
          "SELECT count(*)::int AS n FROM public.eve_admin_memory_entries WHERE tenant_id = $1::uuid",
          [A],
        );
        expect(otherAdminSameTenant.ok).toBe(true);
        expect(otherAdminSameTenant.rows[0]?.n).toBe(0);

        const memBStillThere = await db.query(
          "SELECT is_deleted FROM public.eve_admin_memory_entries WHERE id = $1",
          [memBId],
        );
        expect(memBStillThere.rows[0]?.is_deleted).toBe(false);
      }));

    it("separates platform operators (operator list + aal2) from tenant admins and refuses non-admin staff", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave2B Roles");
        const adminA = await caller(db, A, "admin");
        const staffA = await caller(db, A, "staff");
        const donorA = await caller(db, A, "donor");
        const opA = await caller(db, A, "admin");
        await onOperatorList(db, opA);

        const stateVersion = Number(
          (
            await db.query(
              "SELECT state_version FROM public.eve_governance_state WHERE id = 'global'",
            )
          ).rows[0].state_version,
        );

        for (const nonAdmin of [staffA, donorA]) {
          const deniedMem = await asCaller(
            db,
            nonAdmin,
            "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'communication_preferences', 'Denied', 'Should fail', 'manual', $2::uuid) AS id",
            [A, randomUUID()],
          );
          expect(deniedMem.ok).toBe(false);
          expect(deniedMem.code).toBe("42501");

          const deniedAudit = await asCaller(
            db,
            nonAdmin,
            "SELECT public.append_eve_audit_event_for_session($1::uuid, $2::jsonb) AS r",
            [
              A,
              JSON.stringify({
                action: "audit.tracer.verify",
                target: "eve:global",
                result: "succeeded",
                policyId: "eve-governance-kernel",
                policyStatus: "ready",
                evidenceSummary: "{}",
                changeSummary: "{}",
                decisionSummary: "Denied",
              }),
            ],
          );
          expect(deniedAudit.ok).toBe(false);
          expect(deniedAudit.code).toBe("42501");
        }

        const nonOpKillSwitch = await asOperator(
          adminA,
          "SELECT public.set_eve_kill_switch_for_operator($1::uuid, 'all_automation', true, $2::bigint, $3::uuid, 'Non-operator attempt') AS r",
          [A, stateVersion, randomUUID()],
          "aal2",
        );
        expect(nonOpKillSwitch.ok).toBe(false);
        expect(nonOpKillSwitch.code).toBe("42501");

        const aal1KillSwitch = await asOperator(
          opA,
          "SELECT public.set_eve_kill_switch_for_operator($1::uuid, 'all_automation', true, $2::bigint, $3::uuid, 'No MFA') AS r",
          [A, stateVersion, randomUUID()],
          "aal1",
        );
        expect(aal1KillSwitch.ok).toBe(false);
        expect(aal1KillSwitch.code).toBe("42501");

        const opKillSwitch = await asOperator(
          opA,
          "SELECT public.set_eve_kill_switch_for_operator($1::uuid, 'all_automation', true, $2::bigint, $3::uuid, 'Verified drill') AS r",
          [A, stateVersion, randomUUID()],
          "aal2",
        );
        expect(opKillSwitch.ok).toBe(true);

        const nonOpExpiry = await asOperator(
          adminA,
          "SELECT public.platform_eve_retention_list_expired_artifacts(5) AS r",
          [],
          "aal2",
        );
        expect(nonOpExpiry.ok).toBe(false);
        expect(nonOpExpiry.code).toBe("42501");

        const aal1Expiry = await asOperator(
          opA,
          "SELECT public.platform_eve_retention_list_expired_artifacts(5) AS r",
          [],
          "aal1",
        );
        expect(aal1Expiry.ok).toBe(false);
        expect(aal1Expiry.code).toBe("42501");

        const opExpiry = await asOperator(
          opA,
          "SELECT public.platform_eve_retention_list_expired_artifacts(5) AS r",
          [],
          "aal2",
        );
        expect(opExpiry.ok).toBe(true);
      }));

    it("Plan L969: suspending a tenant or revoking membership immediately blocks assistant reads and writes", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave2B Suspend");
        const adminA = await caller(db, A, "admin");
        const B = await eveOrg(db, "Wave2B Revoke");
        const adminB = await caller(db, B, "admin");

        expect(
          (
            await asCaller(
              db,
              adminA,
              "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'communication_preferences', 'Before suspend', 'Visible now', 'manual', $2::uuid) AS id",
              [A, randomUUID()],
            )
          ).ok,
        ).toBe(true);
        expect(
          (
            await asCaller(
              db,
              adminB,
              "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'communication_preferences', 'Before revoke', 'Visible now', 'manual', $2::uuid) AS id",
              [B, randomUUID()],
            )
          ).ok,
        ).toBe(true);

        await suspend(db, A);
        const readAfterSuspend = await asCaller(
          db,
          adminA,
          "SELECT count(*)::int AS n FROM public.eve_admin_memory_entries",
        );
        expect(readAfterSuspend.ok).toBe(true);
        expect(readAfterSuspend.rows[0]?.n).toBe(0);
        const writeAfterSuspend = await asCaller(
          db,
          adminA,
          "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'communication_preferences', 'After suspend', 'Must fail', 'manual', $2::uuid) AS id",
          [A, randomUUID()],
        );
        expect(writeAfterSuspend.ok).toBe(false);
        expect(writeAfterSuspend.code).toBe("42501");

        await revoke(db, adminB);
        const readAfterRevoke = await asCaller(
          db,
          adminB,
          "SELECT count(*)::int AS n FROM public.eve_admin_memory_entries",
        );
        expect(readAfterRevoke.ok).toBe(true);
        expect(readAfterRevoke.rows[0]?.n).toBe(0);
        const writeAfterRevoke = await asCaller(
          db,
          adminB,
          "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'communication_preferences', 'After revoke', 'Must fail', 'manual', $2::uuid) AS id",
          [B, randomUUID()],
        );
        expect(writeAfterRevoke.ok).toBe(false);
        expect(writeAfterRevoke.code).toBe("42501");
      }));

    it("isolates background worker wrappers: refuses authenticated and anon (42501) and derives tenant strictly from stored anchors", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave2B Worker A");
        const B = await eveOrg(db, "Wave2B Worker B");
        const adminA = await caller(db, A, "admin");

        const notifIdA = randomUUID();
        await db.query(
          `INSERT INTO public.eve_notification_channel_configs
             (tenant_id, channel, enabled, paused, minimum_severity, rich_detail_enabled,
              destination_key, dedupe_window_seconds, max_attempts, retry_base_seconds, policy_version)
           VALUES
             ($1, 'discord', true, false, 'low', false, 'discord:ops-primary', 3600, 3, 60, 1),
             ($2, 'discord', true, false, 'low', false, 'discord:ops-primary', 3600, 3, 60, 1)`,
          [A, B],
        );
        await db.query(
          `INSERT INTO public.eve_notification_records
             (id, tenant_id, channel, destination_class, safe_envelope, dedupe_key, idempotency_key,
              status, attempt_count, next_attempt_at, delivery_expires_at, retention_category, retention_expires_at)
           VALUES ($1, $2, 'discord', 'discord:ops-primary', '{}'::jsonb, $3, $4,
              'pending', 0, now() - interval '1 minute', now() + interval '1 hour', 'notification_record', now() + interval '30 days')`,
          [
            notifIdA,
            A,
            createHash("sha256").update(notifIdA).digest("hex"),
            `eve-notification/${createHash("sha256").update(notifIdA).digest("hex")}`,
          ],
        );

        const workerCalls: Array<[string, unknown[]]> = [
          [
            "SELECT public.read_eve_notification_worker_context($1::uuid) AS r",
            [notifIdA],
          ],
          ["SELECT public.read_eve_governance_for_worker() AS r", []],
          [
            "SELECT public.list_due_eve_engineering_monitors(now(), 5) AS r",
            [],
          ],
        ];
        for (const [sql, params] of workerCalls) {
          const authRes = await asCaller(db, adminA, sql, params);
          expect(authRes.ok, sql).toBe(false);
          expect(authRes.code, sql).toBe("42501");
          const anonRes = await asRoleInTx(db, "anon", sql, params);
          expect(anonRes.ok, sql).toBe(false);
          expect(anonRes.code, sql).toBe("42501");
        }

        const workerCtx = await asService(
          "SELECT public.read_eve_notification_worker_context($1::uuid) AS r",
          [notifIdA],
        );
        expect(workerCtx.ok).toBe(true);
        const payload = workerCtx.rows[0]?.r as Record<string, unknown>;
        expect(payload.tenant_id).toBe(A);
        expect(payload.tenant_id).not.toBe(B);
      }));

    it("WP5 unblocker: private.derive_eve_run_summary_tenant() reads zero profiles.tenant_id and derives tenant from authz.memberships", () =>
      inTx(db, async () => {
        const src = String(
          (
            await db.query(
              "SELECT prosrc FROM pg_proc WHERE oid = 'private.derive_eve_run_summary_tenant()'::regprocedure",
            )
          ).rows[0].prosrc,
        );
        expect(profilesTenantIdReads(src)).toEqual([]);
        expect(src).toMatch(/\bm\.tenant_id\b/);

        const A = await eveOrg(db, "Wave2B WP5 A");
        const B = await eveOrg(db, "Wave2B WP5 B");
        const adminA = await caller(db, A, "admin");
        await db.query(
          "UPDATE public.profiles SET tenant_id = $2 WHERE id = $1",
          [adminA.user, B],
        );
        const summaryId = randomUUID();
        await db.query(
          `INSERT INTO public.eve_run_summaries
             (id, action, governance_decision, decision_reason, status, initiated_by_profile_id)
           VALUES ($1, 'wp5.probe', 'allowed', 'governance_allowed', 'completed', $2)`,
          [summaryId, adminA.user],
        );
        const derived = (
          await db.query(
            "SELECT tenant_id FROM public.eve_run_summaries WHERE id = $1",
            [summaryId],
          )
        ).rows[0]?.tenant_id;
        expect(derived).toBe(A);
      }));
  },
);
