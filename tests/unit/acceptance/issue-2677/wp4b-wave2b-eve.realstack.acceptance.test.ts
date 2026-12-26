import { createClient } from "@supabase/supabase-js";
import type { Database } from "@asym/database/types";
import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { createAdminEveSessionIdentity } from "../../../../packages/api/src/eve/session-ownership/identity";
import { membershipsForRole } from "../../../fixtures/auth-memberships";
import {
  afterEach,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";
import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";

import { executeEveRuntimePolicyConsult } from "../../../../packages/api/src/eve/approval-budget/control";
import { loadEveGovernanceOperatorView } from "../../../../packages/api/src/eve/governance/store";
import { loadActiveEveModelPolicyBinding } from "../../../../packages/api/src/eve/launch-readiness/store";
import { createDefaultEveModelPolicy } from "../../../../packages/api/src/eve/model-policy/schema";
import {
  loadEveModelPolicyById,
  loadEveModelPolicyCatalog,
  loadEveModelPolicyVersions,
} from "../../../../packages/api/src/eve/model-policy/store";
import { loadEveNotificationWorkerContext } from "../../../../packages/api/src/eve/notifications/store";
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
  verifiedOperator,
} from "../issue-2681/eve-human-commands-harness";
import type {
  Answer,
  Caller,
  HumanContext,
} from "../issue-2681/eve-human-commands-harness";
import {
  readColumn,
  readOptionalColumn,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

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
    names.add(readText(match[1]).toLowerCase());
  }

  return [...names]
    .filter((name) =>
      new RegExp(`(?<![\\w$])"?${name}"?\\s*\\.\\s*"?tenant_id\\b`, "i").test(
        source,
      ),
    )
    .sort();
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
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

  it("retires all packages/api/src/eve allowlist sites except the 1-site server-attested launch-readiness boundary and leaves at most four ruled eve-runtime workers with zero key sites", () => {
    const allowlist = z
      .object({
        entries: z.array(
          z.object({ file: z.string(), kind: z.string(), count: z.number() }),
        ),
      })
      .parse(
        JSON.parse(
          readFileSync(
            "docs/security/service-role-client-allowlist.json",
            "utf-8",
          ),
        ),
      );

    const eveApiEntries = allowlist.entries.filter((e) =>
      e.file.startsWith("packages/api/src/eve/"),
    );

    expect(eveApiEntries.map((e) => [e.file, e.kind, e.count])).toEqual([
      [
        "packages/api/src/eve/launch-readiness/route.ts",
        "operation_admin_context",
        1,
      ],
    ]);

    const eveApiCeiling = [...CEILING.entries()].filter(([k]) =>
      k.startsWith("packages/api/src/eve/"),
    );

    expect(eveApiCeiling).toEqual([
      [
        "packages/api/src/eve/launch-readiness/route.ts operation_admin_context",
        1,
      ],
    ]);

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
  }, 120_000);

  it("removes all fifteen Eve tables from rls-deny-by-default-exceptions.json", () => {
    const exceptions = z
      .looseObject({ entries: z.array(z.looseObject({ table: z.string() })) })
      .parse(
        JSON.parse(
          readFileSync(
            "docs/security/rls-deny-by-default-exceptions.json",
            "utf-8",
          ),
        ),
      );

    const listed = new Set(exceptions.entries.map((e) => e.table));

    for (const table of RETIRED_EXCEPTIONS) {
      expect(listed.has(table), table).toBe(false);
    }
  });
});

const transportErrors: unknown[] = [];

function rpcResult(name: string, data: unknown) {
  const worker = name === "read_eve_notification_worker_context";

  const transport: typeof fetch = (input, init) => {
    try {
      expect(postgrestRequestUrl(input).pathname).toBe(`/rest/v1/rpc/${name}`);
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("apikey")).toBe(
        worker ? "offline-worker" : "anon-key",
      );

      return Promise.resolve(Response.json(data));
    } catch (error) {
      transportErrors.push(error);
      throw error;
    }
  };

  if (!worker) {
    return createFakeSupabaseClient(transport);
  }

  return createClient<Database>(FAKE_SUPABASE_URL, "offline-worker", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: transport },
  });
}

describe.skipIf(!ADMIN_URL)(
  "AL-2677 WP4b Wave 2B: Assistant routes & runtime real-stack acceptance",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterEach(() => {
      if (transportErrors.length) {
        throw new AggregateError(
          transportErrors.splice(0),
          "Eve request errors",
        );
      }
    });

    afterAll(() => db.end());

    async function asOperator(
      who: Caller,
      sql: string,
      params: unknown[],
      aal = "aal2",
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

    async function asHumanCtx(
      ctx: HumanContext,
      sql: string,
      params: unknown[] = [],
    ): Promise<Answer> {
      await db.query(
        `SELECT set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true),
                set_config('app.current_tenant_id', '', true)`,
        [ctx.claims, ctx.headers],
      );
      await db.query("SET LOCAL ROLE authenticated");
      const answer = await attempt(db, sql, params);
      await db.query("RESET ROLE");
      await db.query(
        "SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true)",
      );

      return answer;
    }

    it("gives all fifteen retired Eve tables explicit authenticated SELECT and tenant_guard_isolation policies", async () => {
      for (const table of RETIRED_EXCEPTIONS) {
        const policies = await db.query<{
          policyname: string;
          cmd: string;
          roles: string[];
        }>(
          `SELECT policyname, cmd, roles::text[] AS roles
             FROM pg_policies
            WHERE schemaname = 'public' AND tablename = $1`,
          [table],
        );

        expect(
          policies.rows.some(
            (p) =>
              readColumn(p, "policyname") === "tenant_guard_isolation" &&
              p.roles.includes("tenant_guard"),
          ),
          `${table} tenant_guard_isolation`,
        ).toBe(true);
        expect(
          policies.rows.some(
            (p) =>
              readColumn(p, "cmd") === "SELECT" &&
              p.roles.includes("authenticated"),
          ),
          `${table} authenticated SELECT policy`,
        ).toBe(true);
      }
    });

    it("Plan L968: two-tenant assistant isolation refuses cross-tenant reads and writes identically to the person (D-18, AL-2910 under ADR-0241:23: each acting administrator is a verified operator on an aal2 session)", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave2B A");
        const B = await eveOrg(db, "Wave2B B");
        const adminA = await verifiedOperator(db, A);
        const adminA2 = await verifiedOperator(db, A);
        const adminB = await verifiedOperator(db, B);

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

        const ownAssert = await asCaller(
          db,
          adminA,
          "SELECT public.assert_eve_session_ownership_for_session($1::uuid, $2) AS r",
          [A, sessionA],
        );

        expect(ownAssert.ok).toBe(true);

        const crossAssert = await asCaller(
          db,
          adminA,
          "SELECT public.assert_eve_session_ownership_for_session($1::uuid, $2) AS r",
          [A, sessionB],
        );

        const missingAssert = await asCaller(
          db,
          adminA,
          "SELECT public.assert_eve_session_ownership_for_session($1::uuid, $2) AS r",
          [A, `eve-missing-${randomUUID()}`],
        );

        expect(crossAssert.ok).toBe(false);
        expect(missingAssert.ok).toBe(false);
        expect(crossAssert.code).toBe("42501");
        expect(crossAssert.code).toBe(missingAssert.code);
        expect(crossAssert.message).toBe(missingAssert.message);

        const memA = await asCaller(
          db,
          adminA,
          "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'preference', 'Tone', 'Prefer brief summaries', 'manual', $2::uuid) AS id",
          [A, randomUUID()],
        );

        expect(memA.ok).toBe(true);
        const memAId = String(memA.rows[0]?.id);

        const memB = await asCaller(
          db,
          adminB,
          "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'preference', 'B Secret', 'Tenant B note', 'manual', $2::uuid) AS id",
          [B, randomUUID()],
        );

        expect(memB.ok).toBe(true);
        const memBId = String(memB.rows[0]?.id);

        const ownReadA = await asCaller(
          db,
          adminA,
          "SELECT id FROM public.eve_admin_memory_entries WHERE id = $1::uuid",
          [memAId],
        );

        expect(ownReadA.ok).toBe(true);
        expect(ownReadA.rows).toEqual([{ id: memAId }]);

        const ownReadB = await asCaller(
          db,
          adminB,
          "SELECT id FROM public.eve_admin_memory_entries WHERE id = $1::uuid",
          [memBId],
        );

        expect(ownReadB.ok).toBe(true);
        expect(ownReadB.rows).toEqual([{ id: memBId }]);

        const crossMemWrite = await asCaller(
          db,
          adminA,
          "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'preference', 'Cross', 'Cross tenant', 'manual', $2::uuid) AS id",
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
              category: "finding",
              field_path: "repo.branch",
              value: { branch: "develop" },
              provenance: { source: "test" },
              confidence_bps: 9000,
              risk: "low",
              evidence: [{ kind: "test", summary: "unit evidence" }],
              relationship: "independent",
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
          await asCaller(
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
          "SELECT count(*)::int AS n FROM public.eve_admin_memory_entries WHERE id = $1::uuid",
          [memAId],
        );

        expect(otherAdminSameTenant.ok).toBe(true);
        expect(otherAdminSameTenant.rows[0]?.n).toBe(0);

        const crossReadMemB = await asCaller(
          db,
          adminA,
          "SELECT count(*)::int AS n FROM public.eve_admin_memory_entries WHERE id = $1::uuid",
          [memBId],
        );

        expect(crossReadMemB.ok).toBe(true);
        expect(crossReadMemB.rows[0]?.n).toBe(0);

        const memBStillThere = await db.query(
          "SELECT is_deleted FROM public.eve_admin_memory_entries WHERE id = $1",
          [memBId],
        );

        expect(readOptionalColumn(memBStillThere.rows[0], "is_deleted")).toBe(
          false,
        );
      }));

    const govern = (closed: string) =>
      db.query(
        `UPDATE public.eve_governance_state
            SET release_enabled = $1::text <> 'release_enabled',
                emergency_off = $1::text = 'emergency_off',
                policy_status = CASE WHEN $1::text = 'policy_status' THEN 'blocked' ELSE 'ready' END,
                kill_switch_state = kill_switch_state || jsonb_build_object(
                  'all_automation', $1::text = 'all_automation',
                  'production_writes', $1::text = 'production_writes',
                  'force_approval', $1::text = 'force_approval',
                  'active_runs', $1::text = 'active_runs'
                )
          WHERE id = 'global'`,
        [closed],
      );

    it("the database refuses sensitive memory text on manual creates, auto-saves and updates, stores and audits none of it, and accepts near misses", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave2B Memory filter");
        const adminA = await verifiedOperator(db, A);
        await govern("nothing");

        const sensitive = [
          "Their number is 123-45-6789",
          "Call back on (415) 555-2671",
          "phone 4155552671",
          "mobile is +14155552671",
          "telephone: 4155552671",
          "Send it to 742 Evergreen Terrace",
          "Meet at 12 Main Street",
          "street address 742 Evergreen",
          "mailing address: 742 Evergreen",
          "The portal password is example-only",
          `Use sk-${"a1".repeat(8)}`,
          ...["ghp", "github_pat", "sb_secret"].map(
            (prefix) => `Use ${prefix}_${"a1".repeat(8)}`,
          ),
          `Use eyJ${"a".repeat(20)}.${"b".repeat(10)}`,
          "verification code 482193",
          "cvv 123",
          `Ref 4${"1".repeat(15)}`,
          "Write to pat@example.org",
          "ssn 123456789",
          "donor balance is low",
          ...[
            "PRIVATE KEY",
            "ENCRYPTED PRIVATE KEY",
            "RSA PRIVATE KEY",
            "EC PRIVATE KEY",
            "DSA PRIVATE KEY",
            "ED25519 PRIVATE KEY",
            "OPENSSH PRIVATE KEY",
            "PGP PRIVATE KEY BLOCK",
          ].map((header) => `-----BEGIN ${header}-----`),
        ];

        const nearMisses = [
          "Call the phone team before lunch",
          "Rotate the shared password every quarter",
          "The private key rotation is scheduled for next week.",
          "Prose before -----BEGIN PRIVATE KEY-----",
          "-----BEGIN PUBLIC KEY-----",
          "-----BEGIN RSA PUBLIC KEY-----",
        ];

        const save = async (command: string, params: unknown[]) => {
          const answer = await asCaller(
            db,
            adminA,
            `SELECT public.${command} AS result`,
            [A, ...params, randomUUID()],
          );

          expect(answer.ok, answer.message).toBe(true);

          return answer.rows[0]?.result;
        };

        const create = (source: string, title: string, content: string) =>
          save(
            "create_eve_admin_memory_entry($1::uuid, 'admin_private', 'preference', $2, $3, $4, $5::uuid)",
            [title, content, source],
          );

        const entryId = await create(
          "manual",
          "Note",
          "Prefer brief summaries",
        );

        let version = 1;

        const update = (title: string, content: string) =>
          save(
            "update_eve_admin_memory_entry($1::uuid, $2::uuid, $3::bigint, 'preference', $4, $5, $6::uuid)",
            [entryId, version, title, content],
          );

        const samples = [
          { title: "The portal password is example-only", content: "Ask Sam" },
          ...[...sensitive, ...nearMisses].map((content) => ({
            title: "Note",
            content,
          })),
        ];

        const stored: Record<"manual" | "auto_save" | "update", string[]> = {
          manual: [],
          auto_save: [],
          update: [],
        };

        for (const { title, content } of samples) {
          for (const source of ["manual", "auto_save"] as const) {
            if ((await create(source, title, content)) !== null) {
              stored[source].push(content);
            }
          }

          if ((await update(title, content)) !== null) {
            stored.update.push(content);
            version += 1;
          }
        }

        expect(stored).toEqual({
          manual: nearMisses,
          auto_save: nearMisses,
          update: nearMisses,
        });

        const persisted = await db.query<{ content: string }>(
          `SELECT content FROM public.eve_admin_memory_entries WHERE tenant_id = $1
           UNION SELECT content FROM public.eve_admin_memory_history WHERE tenant_id = $1`,
          [A],
        );

        expect(persisted.rows.map((row) => row.content).sort()).toEqual(
          ["Prefer brief summaries", ...nearMisses].sort(),
        );

        const audits = await db.query<{ action: string; row: string }>(
          "SELECT action, to_jsonb(e)::text AS row FROM public.eve_audit_events AS e WHERE tenant_id = $1",
          [A],
        );

        const refusals = audits.rows.filter(
          (row) => row.action === "memory.excluded",
        );

        expect(refusals).toHaveLength((samples.length - nearMisses.length) * 3);

        for (const refusal of refusals) {
          expect(JSON.parse(refusal.row)).toMatchObject({
            result: "blocked",
            target: "admin_memory:blocked",
            evidence_summary:
              '{"exclusionSource": "database_guard", "candidateIncluded": false}',
            change_summary: '{"stored": false}',
          });
        }

        expect(
          sensitive.filter((content) =>
            audits.rows.some((audit) => audit.row.includes(content)),
          ),
        ).toEqual([]);
      }));

    it("keeps memory commands to the entry's owner and the private scope, gates auto-save per owner and category, and keeps audited history after the owner's live entries are gone", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave2B Memory rules");
        const adminA = await verifiedOperator(db, A);
        const adminA2 = await verifiedOperator(db, A);

        const run = (who: Caller, command: string, params: unknown[]) =>
          asCaller(db, who, `SELECT public.${command} AS result`, [
            A,
            ...params,
            randomUUID(),
          ]);

        const createManual = (scopeType: string) =>
          run(
            adminA,
            "create_eve_admin_memory_entry($1::uuid, $2, 'preference', 'Tone', 'Prefer brief summaries', 'manual', $3::uuid)",
            [scopeType],
          );

        const autoSave = async (who: Caller, category: string) => {
          const answer = await run(
            who,
            "create_eve_admin_memory_entry($1::uuid, 'admin_private', $2, 'Tone', 'Prefer brief summaries', 'auto_save', $3::uuid)",
            [category],
          );

          return answer.ok ? "saved" : answer.message;
        };

        await expect(createManual("tenant_operational")).resolves.toMatchObject(
          {
            ok: false,
            code: "22023",
            message: "eve_tenant_operational_memory_disabled",
          },
        );

        const created = await createManual("admin_private");
        expect(created.ok, created.message).toBe(true);
        const entryId = readText(created.rows[0]?.result);

        const found = await asCaller(
          db,
          adminA,
          "SELECT id FROM public.eve_admin_memory_entries WHERE search_vector @@ websearch_to_tsquery('simple', 'tone summaries')",
        );

        expect(found.rows).toEqual([{ id: entryId }]);

        const update = (who: Caller) =>
          run(
            who,
            "update_eve_admin_memory_entry($1::uuid, $2::uuid, 1, 'decision', 'Tone', 'Prefer bullet points', $3::uuid)",
            [entryId],
          );

        const remove = (who: Caller, version: number) =>
          run(
            who,
            "delete_eve_admin_memory_entry($1::uuid, $2::uuid, $3::bigint, $4::uuid)",
            [entryId, version],
          );

        for (const refused of [
          await update(adminA2),
          await remove(adminA2, 1),
        ]) {
          expect(refused).toMatchObject({ ok: false, code: "P0002" });
        }

        const updated = await update(adminA);
        expect(updated.ok, updated.message).toBe(true);
        const removed = await remove(adminA, 2);
        expect(removed.ok, removed.message).toBe(true);

        for (const closed of [
          "release_enabled",
          "emergency_off",
          "policy_status",
          "all_automation",
          "production_writes",
          "force_approval",
          "active_runs",
        ]) {
          await govern(closed);
          await expect(autoSave(adminA, "preference"), closed).resolves.toBe(
            "eve_admin_memory_auto_save_governance_blocked",
          );
        }

        await govern("nothing");

        const setAutoSave = async (
          who: Caller,
          category: string,
          enabled: boolean,
        ) => {
          const setting = await run(
            who,
            "set_eve_admin_memory_auto_save_setting($1::uuid, $2, $3, $4::uuid)",
            [category, enabled],
          );

          expect(setting.ok, setting.message).toBe(true);
        };

        const off = "eve_admin_memory_auto_save_disabled";

        await setAutoSave(adminA, "preference", true);
        await expect(autoSave(adminA, "preference")).resolves.toBe("saved");
        await setAutoSave(adminA, "preference", false);
        await expect(autoSave(adminA, "preference")).resolves.toBe(off);
        await expect(autoSave(adminA, "decision")).resolves.toBe("saved");
        await expect(autoSave(adminA2, "preference")).resolves.toBe("saved");
        await setAutoSave(adminA, "decision", true);
        await setAutoSave(adminA2, "preference", true);
        await expect(autoSave(adminA, "preference")).resolves.toBe(off);

        const audits = await db.query(
          "SELECT action, count(*)::int AS n FROM public.eve_audit_events WHERE tenant_id = $1 GROUP BY action ORDER BY action",
          [A],
        );

        expect(audits.rows).toEqual([
          { action: "memory.auto_save_setting", n: 4 },
          { action: "memory.create", n: 4 },
          { action: "memory.delete", n: 1 },
          { action: "memory.update", n: 1 },
        ]);

        await db.query("DELETE FROM public.profiles WHERE id = $1", [
          adminA.user,
        ]);

        const live = await db.query(
          "SELECT owner_profile_id FROM public.eve_admin_memory_entries WHERE tenant_id = $1",
          [A],
        );

        expect(live.rows).toEqual([{ owner_profile_id: adminA2.user }]);

        const history = await db.query(
          "SELECT version::int, action FROM public.eve_admin_memory_history WHERE entry_id = $1 ORDER BY version",
          [entryId],
        );

        expect(history.rows).toEqual([
          { version: 1, action: "created" },
          { version: 2, action: "updated" },
          { version: 3, action: "deleted" },
        ]);

        const repeated = await attempt(
          db,
          `INSERT INTO public.eve_admin_memory_history
             (entry_id, tenant_id, owner_profile_id, version, action, category, title, content, source, changed_by_profile_id)
           SELECT entry_id, tenant_id, owner_profile_id, version, 'updated', category, title, content, source, changed_by_profile_id
             FROM public.eve_admin_memory_history WHERE entry_id = $1 AND version = 1`,
          [entryId],
        );

        expect(repeated).toMatchObject({ ok: false, code: "23505" });
      }));

    it("blocks automatic memory saves when Active runs is stopped while still allowing manual saves and service-role auto saves when Active runs is false", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave2B Memory active runs");
        const adminA = await verifiedOperator(db, A);

        const run = (who: Caller, command: string, params: unknown[]) =>
          asCaller(db, who, `SELECT public.${command} AS result`, [
            A,
            ...params,
            randomUUID(),
          ]);

        const manualSave = (title: string) =>
          run(
            adminA,
            "create_eve_admin_memory_entry($1::uuid, 'admin_private', 'preference', $2, 'Prefer brief summaries', 'manual', $3::uuid)",
            [title],
          );

        const guardedAutoSave = async () => {
          const answer = await run(
            adminA,
            "create_eve_admin_memory_entry($1::uuid, 'admin_private', 'preference', 'Active runs', 'Prefer brief summaries', 'auto_save', $2::uuid)",
            [],
          );

          return answer.ok ? "saved" : answer.message;
        };

        await govern("active_runs");

        const stoppedManual = await manualSave(
          "Manual while active runs stopped",
        );

        expect(stoppedManual.ok, stoppedManual.message).toBe(true);
        await expect(guardedAutoSave()).resolves.toBe(
          "eve_admin_memory_auto_save_governance_blocked",
        );

        const tracerAutoSaveBlocked = await asRoleInTx(
          db,
          "service_role",
          `SELECT public.create_eve_admin_memory(
              'admin_private', 'preference', 'Tracer auto save', 'Prefer brief summaries',
              'auto_save', $1::uuid, $2::text, $3::uuid, 'admin', $4::uuid,
              'authenticated_admin', $2::text
            ) AS result`,
          [randomUUID(), adminA.user, adminA.user, A],
        );

        expect(tracerAutoSaveBlocked.ok).toBe(false);
        expect(tracerAutoSaveBlocked.message).toBe(
          "eve_admin_memory_auto_save_governance_blocked",
        );

        await govern("nothing");

        const tracerManual = await asRoleInTx(
          db,
          "service_role",
          `SELECT public.create_eve_admin_memory(
              'admin_private', 'preference', 'Tracer manual', 'Prefer brief summaries',
              'manual', $1::uuid, $2::text, $3::uuid, 'admin', $4::uuid,
              'authenticated_admin', $2::text
            ) AS result`,
          [randomUUID(), adminA.user, adminA.user, A],
        );

        expect(tracerManual.ok, tracerManual.message).toBe(true);

        const tracerAutoSaveAllowed = await asRoleInTx(
          db,
          "service_role",
          `SELECT public.create_eve_admin_memory(
              'admin_private', 'preference', 'Tracer auto save allowed', 'Prefer brief summaries',
              'auto_save', $1::uuid, $2::text, $3::uuid, 'admin', $4::uuid,
              'authenticated_admin', $2::text
            ) AS result`,
          [randomUUID(), adminA.user, adminA.user, A],
        );

        expect(tracerAutoSaveAllowed.ok, tracerAutoSaveAllowed.message).toBe(
          true,
        );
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
          readColumn(
            (
              await db.query(
                "SELECT state_version FROM public.eve_governance_state WHERE id = 'global'",
              )
            ).rows[0],
            "state_version",
          ),
        );

        for (const nonAdmin of [staffA, donorA]) {
          const deniedMem = await asCaller(
            db,
            nonAdmin,
            "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'preference', 'Denied', 'Should fail', 'manual', $2::uuid) AS id",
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

    it("Plan L969: suspending a tenant or revoking membership immediately blocks assistant reads and writes on the same pre-admitted session (D-18, AL-2910 under ADR-0241:23: each acting administrator is a verified operator on an aal2 session)", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave2B Suspend");
        const adminA = await verifiedOperator(db, A);
        const B = await eveOrg(db, "Wave2B Revoke");
        const adminB = await verifiedOperator(db, B);

        const ctxA = await humanContext(db, adminA);
        const ctxB = await humanContext(db, adminB);

        const createdA = await asHumanCtx(
          ctxA,
          "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'preference', 'Before suspend', 'Visible now', 'manual', $2::uuid) AS id",
          [A, randomUUID()],
        );

        expect(createdA.ok).toBe(true);

        const createdB = await asHumanCtx(
          ctxB,
          "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'preference', 'Before revoke', 'Visible now', 'manual', $2::uuid) AS id",
          [B, randomUUID()],
        );

        expect(createdB.ok).toBe(true);

        const readBeforeSuspend = await asHumanCtx(
          ctxA,
          "SELECT count(*)::int AS n FROM public.eve_admin_memory_entries WHERE id = $1::uuid",
          [String(createdA.rows[0]?.id)],
        );

        expect(readBeforeSuspend.ok).toBe(true);
        expect(readBeforeSuspend.rows[0]?.n).toBe(1);

        const readBeforeRevoke = await asHumanCtx(
          ctxB,
          "SELECT count(*)::int AS n FROM public.eve_admin_memory_entries WHERE id = $1::uuid",
          [String(createdB.rows[0]?.id)],
        );

        expect(readBeforeRevoke.ok).toBe(true);
        expect(readBeforeRevoke.rows[0]?.n).toBe(1);

        await suspend(db, A);

        const readAfterSuspend = await asHumanCtx(
          ctxA,
          "SELECT count(*)::int AS n FROM public.eve_admin_memory_entries",
        );

        expect(readAfterSuspend.ok).toBe(true);
        expect(readAfterSuspend.rows[0]?.n).toBe(0);

        const writeAfterSuspend = await asHumanCtx(
          ctxA,
          "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'preference', 'After suspend', 'Must fail', 'manual', $2::uuid) AS id",
          [A, randomUUID()],
        );

        expect(writeAfterSuspend.ok).toBe(false);
        expect(writeAfterSuspend.code).toBe("42501");

        await revoke(db, adminB);

        const readAfterRevoke = await asHumanCtx(
          ctxB,
          "SELECT count(*)::int AS n FROM public.eve_admin_memory_entries",
        );

        expect(readAfterRevoke.ok).toBe(true);
        expect(readAfterRevoke.rows[0]?.n).toBe(0);

        const writeAfterRevoke = await asHumanCtx(
          ctxB,
          "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'preference', 'After revoke', 'Must fail', 'manual', $2::uuid) AS id",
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

        const workerCalls: [string, unknown[]][] = [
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
        const payload = readRow(readColumn(workerCtx.rows[0], "r"));
        expect(payload.tenant_id).toBe(A);
        expect(payload.tenant_id).not.toBe(B);

        const parsedWorkerCtx = await loadEveNotificationWorkerContext({
          notificationId: notifIdA,
          supabaseAdmin: rpcResult(
            "read_eve_notification_worker_context",
            payload,
          ),
        });

        const channelConfig: unknown = expect.objectContaining({
          tenantId: A,
          channel: "discord",
          destinationKey: "discord:ops-primary",
        });

        expect(parsedWorkerCtx).toMatchObject({
          tenantId: A,
          channel: "discord",
          channelConfig,
        });

        const unknownNotifId = randomUUID();

        const unknownCtx = await asService(
          "SELECT public.read_eve_notification_worker_context($1::uuid) AS r",
          [unknownNotifId],
        );

        expect(unknownCtx.ok).toBe(true);

        const parsedUnknown = await loadEveNotificationWorkerContext({
          notificationId: unknownNotifId,
          supabaseAdmin: rpcResult(
            "read_eve_notification_worker_context",
            unknownCtx.rows[0]?.r,
          ),
        });

        expect(parsedUnknown).toBeNull();
      }));

    it("parses real PG17 operator governance view and executes expired manifest listing (empty and populated)", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave2B GovView");
        const opA = await caller(db, A, "admin");
        await onOperatorList(db, opA);

        const viewRes = await asOperator(
          opA,
          "SELECT public.read_eve_governance_view_for_operator($1::uuid) AS r",
          [A],
          "aal2",
        );

        expect(viewRes.ok, viewRes.message).toBe(true);

        const parsedView = await loadEveGovernanceOperatorView({
          tenantId: A,
          sessionClient: rpcResult(
            "read_eve_governance_view_for_operator",
            viewRes.rows[0]?.r,
          ),
        });

        expect(parsedView.system.source).toBe("persisted");
        expect(Array.isArray(parsedView.recentRuns)).toBe(true);
        expect(Array.isArray(parsedView.auditHistory)).toBe(true);

        const emptyManifests = await asOperator(
          opA,
          "SELECT public.platform_eve_retention_list_expired_manifests(10) AS r",
          [],
          "aal2",
        );

        expect(emptyManifests.ok, emptyManifests.message).toBe(true);
        expect(emptyManifests.rows[0]?.r).toEqual([]);

        const auditId = randomUUID();
        const manifestId = randomUUID();
        await db.query(
          `INSERT INTO public.eve_audit_events
             (id, tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
              initiator_type, initiator_id, policy_id, policy_status, action, result,
              evidence_summary, change_summary, decision_summary, redaction_version)
           VALUES ($1, $2, $3::text, $3::uuid, 'admin', 'admin', 'authenticated_admin', $3::text,
              'eve-launch', 'ready', 'launch.manifest', 'succeeded', '{}', '{}', 'fixture', 'eve-audit-v1')`,
          [auditId, A, opA.user],
        );
        await db.query(
          `INSERT INTO public.eve_launch_manifests
             (id, tenant_id, status, content_hash, environment, revision, deployment_id,
              migration_version, governance_state_version, policy_version,
              model_policy_revision, eval_config_revision, generated_at, expires_at,
              document, evaluation, audit_id, created_by_profile_id,
              retention_category, retention_expires_at, created_at)
           VALUES ($1, $2, 'completed', repeat('a', 64), 'staging', repeat('b', 40),
              'deploy-wave2b-test', '20270137010000_wp4b_wave2b_eve', 1, 1,
              repeat('c', 64), repeat('d', 64),
              now() - interval '3 days', now() - interval '2 days' - interval '1 hour',
              '{"schemaVersion":"eve-launch-manifest-v1"}'::jsonb,
              '{"ready":false,"blockers":[]}'::jsonb,
              $3, $4, 'launch_manifest', now() - interval '1 day', now() - interval '2 days')`,
          [manifestId, A, auditId, opA.user],
        );

        const populatedManifests = await asOperator(
          opA,
          "SELECT public.platform_eve_retention_list_expired_manifests(10) AS r",
          [],
          "aal2",
        );

        expect(populatedManifests.ok, populatedManifests.message).toBe(true);
        expect(populatedManifests.rows[0]?.r).toEqual([
          { id: manifestId, tenant_id: A },
        ]);
      }));

    it("executes PG17 FOR SHARE / FOR UPDATE / EXCLUDED RPCs, unconfigured budget pause, aal2 operator elevation, NULL version refusal, and auto-save lock (D-18, AL-2910 under ADR-0241:23: each acting administrator is a verified operator on an aal2 session, and the operator's approval request on an aal1 session, which this test admitted, is refused 42501 before the same request on aal2 is admitted)", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave2B PG17 RPCs");
        const adminA = await verifiedOperator(db, A);
        const opA = await caller(db, A, "admin");
        await onOperatorList(db, opA);

        await db.query(
          `UPDATE public.eve_governance_state
              SET release_enabled = true,
                  emergency_off = false,
                  policy_status = 'ready',
                  kill_switch_state = jsonb_build_object(
                    'all_automation', false,
                    'active_runs', false,
                    'github_actions', false,
                    'production_writes', false,
                    'sandbox_networking', false,
                    'dynamic_workflows', false,
                    'model_policy_changes', false,
                    'force_approval', false
                  )
            WHERE id = 'global'`,
        );
        await db.query(
          `UPDATE public.eve_approval_policies
              SET operational_mode = 'allow'
            WHERE trust_zone = 'engineering'`,
        );

        const sessionId = `eve-budget-session-${randomUUID()}`;

        const claimed = await asCaller(
          db,
          adminA,
          "SELECT public.claim_eve_session_ownership_for_session($1::uuid, $2, 'authenticated_admin') AS r",
          [A, sessionId],
        );

        expect(claimed.ok, claimed.message).toBe(true);

        const configuredConsult = await asCaller(
          db,
          adminA,
          "SELECT public.consult_eve_runtime_budget_for_session($1::uuid, 'engineering.shared_context.write', 'shared:test', $2::uuid, $3::uuid, $4) AS r",
          [A, randomUUID(), randomUUID(), sessionId],
        );

        expect(configuredConsult.ok, configuredConsult.message).toBe(true);

        const adminIdentity = createAdminEveSessionIdentity({
          userId: adminA.user,
          profileId: adminA.user,
          role: "admin",
          email: null,
          isAuthenticated: true,
          tenantId: A,
          memberships: membershipsForRole("admin", A),
        });

        if (!adminIdentity.ok) {
          throw new Error(adminIdentity.reason);
        }

        const parsedConfigured = await executeEveRuntimePolicyConsult({
          actionId: "engineering.shared_context.write",
          identity: adminIdentity.identity,
          sessionId,
          targetKey: "shared:test",
          sessionClient: rpcResult(
            "consult_eve_runtime_budget_for_session",
            configuredConsult.rows[0]?.r,
          ),
        });

        expect(parsedConfigured).toMatchObject({
          actionId: "engineering.shared_context.write",
          decision: "allow",
          reason: "operational_policy_allowed",
        });

        await db.query(
          `UPDATE public.eve_action_policy_catalog
              SET budget_scope_id = 'missing-budget-scope'
            WHERE action_id = 'engineering.shared_context.write'`,
        );

        const unconfiguredConsult = await asCaller(
          db,
          adminA,
          "SELECT public.consult_eve_runtime_budget_for_session($1::uuid, 'engineering.shared_context.write', 'shared:nobudget', $2::uuid, $3::uuid, $4) AS r",
          [A, randomUUID(), randomUUID(), sessionId],
        );

        expect(unconfiguredConsult.ok, unconfiguredConsult.message).toBe(true);
        expect(unconfiguredConsult.rows[0]?.r).toMatchObject({
          actionId: "engineering.shared_context.write",
          decision: "pause",
          reason: "budget_not_configured",
        });

        const claim1 = randomUUID();
        const claim2 = randomUUID();
        const conflictId = randomUUID();

        const append1 = await asCaller(
          db,
          adminA,
          "SELECT public.append_eve_shared_context_claim_for_session($1::uuid, $2::jsonb, NULL::jsonb) AS r",
          [
            A,
            JSON.stringify({
              id: claim1,
              root_session_id: sessionId,
              session_id: sessionId,
              accountable_run_id: sessionId,
              writer_subagent_id: "code_reviewer",
              schema_version: 1,
              category: "finding",
              field_path: "repo.status",
              value: { ok: true },
              provenance: { source: "test" },
              confidence_bps: 8000,
              risk: "low",
              evidence: [{ kind: "test", summary: "first" }],
              relationship: "independent",
              related_claim_ids: [],
            }),
          ],
        );

        expect(append1.ok, append1.message).toBe(true);

        const append2 = await asCaller(
          db,
          adminA,
          "SELECT public.append_eve_shared_context_claim_for_session($1::uuid, $2::jsonb, $3::jsonb) AS r",
          [
            A,
            JSON.stringify({
              id: claim2,
              root_session_id: sessionId,
              session_id: sessionId,
              accountable_run_id: sessionId,
              writer_subagent_id: "security_reviewer",
              schema_version: 1,
              category: "finding",
              field_path: "repo.status",
              value: { ok: false },
              provenance: { source: "test" },
              confidence_bps: 9000,
              risk: "low",
              evidence: [{ kind: "test", summary: "second" }],
              relationship: "contradicts",
              related_claim_ids: [claim1],
            }),
            JSON.stringify({
              id: conflictId,
              root_session_id: sessionId,
              field_path: "repo.status",
              claim_ids: [claim1, claim2],
              risk: "low",
            }),
          ],
        );

        expect(append2.ok, append2.message).toBe(true);

        const resolved = await asCaller(
          db,
          adminA,
          "SELECT public.resolve_eve_shared_context_conflict_for_session($1::uuid, $2::jsonb) AS r",
          [
            A,
            JSON.stringify({
              conflict_id: conflictId,
              policy_id: "eve-shared-context-v1",
              selected_claim_ids: [claim2],
              evidence: [{ kind: "review", summary: "chosen" }],
              outcome: "Selected security finding",
            }),
          ],
        );

        expect(resolved.ok, resolved.message).toBe(true);

        const runSummaryId = randomUUID();

        const decisionInsert = await asCaller(
          db,
          adminA,
          "SELECT public.record_eve_governance_decision_for_session($1::uuid, $2::jsonb) AS r",
          [
            A,
            JSON.stringify({
              id: runSummaryId,
              action: "session.test",
              target: "repo:core",
              decision: "allowed",
              reason: "governance_allowed",
              status: "started",
              stateVersion: 1,
              accountableTrigger: "admin_session",
              summary: { phase: 1 },
            }),
          ],
        );

        expect(decisionInsert.ok, decisionInsert.message).toBe(true);

        const decisionUpdate = await asCaller(
          db,
          adminA,
          "SELECT public.record_eve_governance_decision_for_session($1::uuid, $2::jsonb) AS r",
          [
            A,
            JSON.stringify({
              id: runSummaryId,
              action: "session.test",
              target: "repo:core",
              decision: "allowed",
              reason: "governance_allowed",
              status: "completed",
              stateVersion: 1,
              accountableTrigger: "admin_session",
              summary: { phase: 2 },
            }),
          ],
        );

        expect(decisionUpdate.ok, decisionUpdate.message).toBe(true);

        const updatedStatus = readRows(
          (
            await db.query(
              "SELECT status, summary FROM public.eve_run_summaries WHERE id = $1",
              [runSummaryId],
            )
          ).rows,
        )[0];

        expect(updatedStatus).toEqual({
          status: "completed",
          summary: { phase: 2 },
        });

        const autoSaved = await asCaller(
          db,
          adminA,
          "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'preference', 'Auto note', 'Saved under lock', 'auto_save', $2::uuid) AS id",
          [A, randomUUID()],
        );

        expect(autoSaved.ok, autoSaved.message).toBe(true);
        const autoSavedId = String(autoSaved.rows[0]?.id);

        const nullVersionUpdate = await asCaller(
          db,
          adminA,
          "SELECT public.update_eve_admin_memory_entry($1::uuid, $2::uuid, NULL::bigint, 'preference', 'Title', 'Body', $3::uuid) AS v",
          [A, autoSavedId, randomUUID()],
        );

        expect(nullVersionUpdate.ok).toBe(false);
        expect(nullVersionUpdate.code).toBe("40001");

        const nullVersionDelete = await asCaller(
          db,
          adminA,
          "SELECT public.delete_eve_admin_memory_entry($1::uuid, $2::uuid, NULL::bigint, $3::uuid) AS v",
          [A, autoSavedId, randomUUID()],
        );

        expect(nullVersionDelete.ok).toBe(false);
        expect(nullVersionDelete.code).toBe("40001");

        const opApprovalReqAal1 = await asOperator(
          opA,
          "SELECT public.request_eve_policy_approval_for_session($1::uuid, 'engineering.github_operation.write', 'repo:aal', $2::uuid) AS id",
          [A, randomUUID()],
          "aal1",
        );

        expect(opApprovalReqAal1).toMatchObject({
          ok: false,
          code: "42501",
          message:
            "platform: a platform command needs a session verified with a second factor",
        });

        const opApprovalReq = await asOperator(
          opA,
          "SELECT public.request_eve_policy_approval_for_session($1::uuid, 'engineering.github_operation.write', 'repo:aal', $2::uuid) AS id",
          [A, randomUUID()],
          "aal2",
        );

        expect(opApprovalReq.ok, opApprovalReq.message).toBe(true);
        const opApprovalId = String(opApprovalReq.rows[0]?.id);

        const opDecideAal1 = await asOperator(
          opA,
          "SELECT public.decide_eve_policy_approval_for_session($1::uuid, $2::uuid, true, 'Missing grant aal1', $3::uuid) AS ok",
          [A, opApprovalId, randomUUID()],
          "aal1",
        );

        expect(opDecideAal1.ok).toBe(false);
        expect(opDecideAal1.code).toBe("42501");

        const opDecideAal2NoGrant = await asOperator(
          opA,
          "SELECT public.decide_eve_policy_approval_for_session($1::uuid, $2::uuid, true, 'Missing grant aal2', $3::uuid) AS ok",
          [A, opApprovalId, randomUUID()],
          "aal2",
        );

        expect(opDecideAal2NoGrant.ok).toBe(false);
        expect(opDecideAal2NoGrant.code).toBe("42501");

        await db.query(
          `INSERT INTO public.eve_policy_permission_grants
             (tenant_id, profile_id, permission, is_active, granted_by_profile_id)
           VALUES ($1, $2, 'approval.policy.manage', true, $3)`,
          [A, opA.user, adminA.user],
        );

        const opDecideWithGrant = await asOperator(
          opA,
          "SELECT public.decide_eve_policy_approval_for_session($1::uuid, $2::uuid, true, 'Explicit tenant grant', $3::uuid) AS ok",
          [A, opApprovalId, randomUUID()],
          "aal2",
        );

        expect(opDecideWithGrant.ok, opDecideWithGrant.message).toBe(true);
      }));

    it("preserves auth.users.id namespace for owner_actor_id and audit actor_id when profiles.id <> auth.users.id, and enforces profile resolution precedence (D-18, AL-2910 under ADR-0241:23: each acting administrator is a verified operator on an aal2 session)", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave2B DivergentProfile");
        const adminA = await verifiedOperator(db, A);
        const distinctProfileId = randomUUID();
        const otherUserId = randomUUID();
        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now()), ($3, $4, now())",
          [
            distinctProfileId,
            `profile-host-${distinctProfileId.slice(0, 8)}@example.test`,
            otherUserId,
            `other-user-${otherUserId.slice(0, 8)}@example.test`,
          ],
        );
        await db.query(
          "ALTER TABLE public.profiles DROP CONSTRAINT profiles_user_id_matches_id",
        );
        await db.query("DELETE FROM public.profiles WHERE id = $1", [
          adminA.user,
        ]);
        await db.query(
          "UPDATE public.profiles SET user_id = $2 WHERE id = $1",
          [distinctProfileId, adminA.user],
        );

        const resolvedForAdmin = readOptionalColumn(
          (
            await db.query(
              "SELECT private.eve_actor_profile_id($1::uuid) AS pid",
              [adminA.user],
            )
          ).rows[0],
          "pid",
        );

        expect(resolvedForAdmin).toBe(distinctProfileId);

        const resolvedForStolenId = readOptionalColumn(
          (
            await db.query(
              "SELECT private.eve_actor_profile_id($1::uuid) AS pid",
              [distinctProfileId],
            )
          ).rows[0],
          "pid",
        );

        expect(resolvedForStolenId).toBeNull();

        const legacySession = `eve-legacy-${randomUUID()}`;
        await db.query(
          `INSERT INTO public.eve_session_ownership
             (session_id, tenant_id, owner_actor_id, owner_profile_id,
              identity_mode, actor_role, initiator_type, initiator_id)
           VALUES ($1, $2, $3, $4, 'admin', 'admin', 'authenticated_admin', $3)`,
          [legacySession, A, adminA.user, distinctProfileId],
        );

        const asserted = await asCaller(
          db,
          adminA,
          "SELECT public.assert_eve_session_ownership_for_session($1::uuid, $2) AS r",
          [A, legacySession],
        );

        expect(asserted.ok, asserted.message).toBe(true);

        const reclaimed = await asCaller(
          db,
          adminA,
          "SELECT public.claim_eve_session_ownership_for_session($1::uuid, $2, 'authenticated_admin') AS r",
          [A, legacySession],
        );

        expect(reclaimed.ok, reclaimed.message).toBe(true);

        const auditId = randomUUID();

        const appended = await asCaller(
          db,
          adminA,
          "SELECT public.append_eve_audit_event_for_session($1::uuid, $2::jsonb) AS r",
          [
            A,
            JSON.stringify({
              id: auditId,
              policyId: "eve-governance-kernel",
              policyStatus: "ready",
              action: "audit.identity_check",
              result: "succeeded",
              evidenceSummary: "{}",
              changeSummary: "{}",
              decisionSummary: "Identity consistency check",
            }),
          ],
        );

        expect(appended.ok, appended.message).toBe(true);

        const storedAudit = readRows(
          (
            await db.query(
              "SELECT actor_id, actor_profile_id, initiator_id FROM public.eve_audit_events WHERE id = $1",
              [auditId],
            )
          ).rows,
        )[0];

        expect(storedAudit).toEqual({
          actor_id: adminA.user,
          actor_profile_id: distinctProfileId,
          initiator_id: adminA.user,
        });
      }));

    it("returns active model policy and lookup-by-ID independently of >30 newer drafts (D-18, AL-2910 under ADR-0241:23: each acting administrator is a verified operator on an aal2 session)", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave2B ModelPolicy");
        const adminA = await verifiedOperator(db, A);
        const defaultDoc = createDefaultEveModelPolicy();
        const activeId = randomUUID();
        const activeHash = "1".repeat(64);

        const evalSummary = {
          status: "passed",
          evaluatedAt: new Date().toISOString(),
          checks: [{ id: "schema", passed: true, message: "ok" }],
        };

        await db.query(
          "DELETE FROM public.eve_model_policies WHERE scope_type = 'platform' AND tenant_id IS NULL",
        );
        await db.query(
          `INSERT INTO public.eve_model_policies
             (id, scope_type, tenant_id, version, status, policy, policy_hash,
              eval_status, eval_summary, evaluated_at, activated_at, created_by_profile_id)
           VALUES ($1, 'platform', NULL, 1, 'active', $2::jsonb, $3,
              'passed', $4::jsonb, now(), now(), $5)`,
          [
            activeId,
            JSON.stringify(defaultDoc),
            activeHash,
            JSON.stringify(evalSummary),
            adminA.user,
          ],
        );

        for (let v = 2; v <= 36; v += 1) {
          await db.query(
            `INSERT INTO public.eve_model_policies
               (id, scope_type, tenant_id, version, status, policy, policy_hash,
                eval_status, created_by_profile_id)
             VALUES ($1, 'platform', NULL, $2, 'draft', $3::jsonb, $4, 'not_evaluated', $5)`,
            [
              randomUUID(),
              v,
              JSON.stringify(defaultDoc),
              v.toString(16).padStart(64, "0"),
              adminA.user,
            ],
          );
        }

        const catalogRes = await asCaller(
          db,
          adminA,
          "SELECT public.read_eve_model_policy_catalog($1::uuid, 30) AS r",
          [A],
        );

        expect(catalogRes.ok, catalogRes.message).toBe(true);

        const binding = await loadActiveEveModelPolicyBinding({
          tenantId: A,
          sessionClient: rpcResult(
            "read_eve_model_policy_catalog",
            catalogRes.rows[0]?.r,
          ),
        });

        expect(binding).toEqual({ revision: activeHash, version: 1 });

        const byIdRes = await asCaller(
          db,
          adminA,
          "SELECT public.read_eve_model_policy_by_id($1::uuid, $2::uuid) AS r",
          [A, activeId],
        );

        expect(byIdRes.ok, byIdRes.message).toBe(true);

        const loadedById = await loadEveModelPolicyById({
          tenantId: A,
          policyId: activeId,
          sessionClient: rpcResult(
            "read_eve_model_policy_by_id",
            byIdRes.rows[0]?.r,
          ),
        });

        expect(loadedById?.id).toBe(activeId);
        expect(loadedById?.version).toBe(1);

        const missingRes = await asCaller(
          db,
          adminA,
          "SELECT public.read_eve_model_policy_by_id($1::uuid, $2::uuid) AS r",
          [A, randomUUID()],
        );

        expect(missingRes.ok, missingRes.message).toBe(true);
        expect(missingRes.rows[0]?.r).toBeNull();

        const pageRes = await asCaller(
          db,
          adminA,
          "SELECT public.read_eve_model_policy_catalog($1::uuid, 31) AS r",
          [A],
        );

        const catalog = await loadEveModelPolicyCatalog({
          tenantId: A,
          sessionClient: rpcResult(
            "read_eve_model_policy_catalog",
            pageRes.rows[0]?.r,
          ),
        });

        expect(catalog.policies.map(({ version }) => version)).toEqual(
          Array.from({ length: 30 }, (_, index) => 36 - index),
        );
        expect(catalog.nextBeforeVersion).toBe(7);

        const readVersions =
          "SELECT public.read_eve_model_policy_versions($1::uuid, $2::integer, $3::integer) AS r";

        const versionsOf = (answer: Answer) =>
          z
            .array(z.object({ version: z.number() }))
            .parse(answer.rows[0]?.r)
            .map(({ version }) => version);

        const olderRes = await asCaller(db, adminA, readVersions, [A, 7, 31]);
        expect(olderRes.ok, olderRes.message).toBe(true);

        const older = await loadEveModelPolicyVersions({
          tenantId: A,
          beforeVersion: 7,
          sessionClient: rpcResult(
            "read_eve_model_policy_versions",
            olderRes.rows[0]?.r,
          ),
        });

        expect(older.nextBeforeVersion).toBeUndefined();
        expect(older.policies.map(({ version }) => version)).toEqual([
          6, 5, 4, 3, 2, 1,
        ]);
        expect(older.policies.at(-1)?.id).toBe(activeId);

        for (const [before, limit, expected] of [
          [7, 2, [6, 5]],
          [7, 0, [6]],
          [1, 31, []],
          [null, 31, []],
        ] as const) {
          const page = await asCaller(db, adminA, readVersions, [
            A,
            before,
            limit,
          ]);

          expect(page.ok, page.message).toBe(true);
          expect(versionsOf(page)).toEqual(expected);
        }

        const defaultPage = await asCaller(db, adminA, readVersions, [
          A,
          37,
          null,
        ]);

        expect(versionsOf(defaultPage)).toHaveLength(30);

        const administrator = await caller(db, A, "admin");

        const refusals = {
          administrator: await asOperator(administrator, readVersions, [
            A,
            7,
            31,
          ]),
          aal1: await asOperator(adminA, readVersions, [A, 7, 31], "aal1"),
          anon: await asRoleInTx(db, "anon", readVersions, [A, 7, 31]),
          service: await asService(readVersions, [A, 7, 31]),
        };

        for (const answer of [refusals.administrator, refusals.aal1]) {
          expect(answer).toMatchObject({ ok: false, code: "42501" });
          expect(answer.message).toMatch(/^platform: /);
        }

        for (const answer of [refusals.anon, refusals.service]) {
          expect(answer).toMatchObject({
            ok: false,
            code: "42501",
            message:
              "permission denied for function read_eve_model_policy_versions",
          });
        }
      }));

    it("executes the Down header cleanly in a rolled-back transaction without stripping prior migrations' tenant_guard grants", () =>
      inTx(db, async () => {
        const sql = readFileSync(
          "supabase/migrations/20270137010000_wp4b_wave2b_eve.sql",
          "utf-8",
        );

        const lines = sql.split(/\r?\n/);
        const startIdx = lines.findIndex((l) => /^--\s+BEGIN;\s*$/.test(l));

        const endIdx = lines.findIndex(
          (l, idx) => idx > startIdx && /^--\s+COMMIT;\s*$/.test(l),
        );

        expect(startIdx).toBeGreaterThan(-1);
        expect(endIdx).toBeGreaterThan(startIdx);

        const downSql = lines
          .slice(startIdx + 1, endIdx)
          .map((l) => l.replace(/^--\s{0,3}/, ""))
          .join("\n");

        expect(downSql).toContain(
          "CREATE OR REPLACE FUNCTION private.derive_eve_run_summary_tenant()",
        );

        await db.query(downSql);

        const notifPrivs = readRows(
          (
            await db.query(
              `SELECT has_table_privilege('tenant_guard', 'public.eve_notification_records', 'SELECT') AS sel,
                    has_table_privilege('tenant_guard', 'public.eve_notification_records', 'DELETE') AS del`,
            )
          ).rows,
        )[0];

        expect(notifPrivs).toEqual({ sel: true, del: true });

        const summaryPrivs = readRows(
          (
            await db.query(
              `SELECT has_column_privilege('tenant_guard', 'public.eve_run_summaries', 'id', 'SELECT') AS sel_id,
                    has_column_privilege('tenant_guard', 'public.eve_run_summaries', 'expires_at', 'UPDATE') AS upd_exp,
                    has_table_privilege('tenant_guard', 'public.eve_run_summaries', 'DELETE') AS del,
                    has_column_privilege('tenant_guard', 'public.eve_run_summaries', 'action', 'SELECT') AS sel_action`,
            )
          ).rows,
        )[0];

        expect(summaryPrivs).toEqual({
          sel_id: true,
          upd_exp: true,
          del: true,
          sel_action: false,
        });
      }));

    it("WP5 unblocker: private.derive_eve_run_summary_tenant() reads zero profiles.tenant_id and derives tenant from authz.memberships", () =>
      inTx(db, async () => {
        const src = String(
          readColumn(
            (
              await db.query(
                "SELECT prosrc FROM pg_proc WHERE oid = 'private.derive_eve_run_summary_tenant()'::regprocedure",
              )
            ).rows[0],
            "prosrc",
          ),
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

        const derived = readOptionalColumn(
          (
            await db.query(
              "SELECT tenant_id FROM public.eve_run_summaries WHERE id = $1",
              [summaryId],
            )
          ).rows[0],
          "tenant_id",
        );

        expect(derived).toBe(A);
      }));

    it("enforces governance FOR SHARE lock, cross-admin approval decisions, and server-derived model-policy evaluation (D-18, AL-2910 under ADR-0241:23: each acting administrator is a verified operator on an aal2 session)", () =>
      inTx(db, async () => {
        const runtimeBudgetDef = String(
          readOptionalColumn(
            (
              await db.query(
                "SELECT pg_get_functiondef('tenant_guard.consult_eve_runtime_budget_for_session(uuid,text,text,uuid,uuid,text)'::regprocedure) AS def",
              )
            ).rows[0],
            "def",
          ),
        );

        expect(runtimeBudgetDef).toContain(
          "private.eve_lock_governance_snapshot()",
        );

        const A = await eveOrg(db, "Wave2B CodexP1 A");
        const B = await eveOrg(db, "Wave2B CodexP1 B");
        const requesterA = await verifiedOperator(db, A);
        const approverA = await verifiedOperator(db, A);
        const approverB = await verifiedOperator(db, B);

        await db.query(
          `INSERT INTO public.eve_policy_permission_grants
             (tenant_id, profile_id, permission, is_active, granted_by_profile_id)
           VALUES ($1, $2, 'approval.policy.manage', true, $2),
                  ($3, $4, 'approval.policy.manage', true, $4)`,
          [A, approverA.user, B, approverB.user],
        );

        const reqRes = await asCaller(
          db,
          requesterA,
          "SELECT public.request_eve_policy_approval_for_session($1::uuid, 'engineering.github_operation.write', 'repo:cross-admin', $2::uuid) AS id",
          [A, randomUUID()],
        );

        expect(reqRes.ok, reqRes.message).toBe(true);
        const approvalId = String(reqRes.rows[0]?.id);

        const crossTenantDecide = await asCaller(
          db,
          approverB,
          "SELECT public.decide_eve_policy_approval_for_session($1::uuid, $2::uuid, true, 'Wrong tenant', $3::uuid) AS ok",
          [B, approvalId, randomUUID()],
        );

        expect(crossTenantDecide.ok).toBe(false);
        expect(crossTenantDecide.code).toBe("P0002");

        const crossAdminDecide = await asCaller(
          db,
          approverA,
          "SELECT public.decide_eve_policy_approval_for_session($1::uuid, $2::uuid, true, 'Authorized approver', $3::uuid) AS ok",
          [A, approvalId, randomUUID()],
        );

        expect(crossAdminDecide.ok, crossAdminDecide.message).toBe(true);

        await db.query(
          `UPDATE public.eve_governance_state
              SET release_enabled = true,
                  emergency_off = false,
                  policy_status = 'ready',
                  kill_switch_state = jsonb_build_object(
                    'all_automation', false,
                    'active_runs', false,
                    'github_actions', false,
                    'production_writes', false,
                    'sandbox_networking', false,
                    'dynamic_workflows', false,
                    'model_policy_changes', false,
                    'force_approval', false
                  )
            WHERE id = 'global'`,
        );
        await db.query(
          `INSERT INTO public.eve_ai_settings_grants
             (tenant_id, profile_id, permission, is_active, granted_by_profile_id)
           VALUES ($1, $2, 'ai.settings.manage', true, $2)`,
          [A, approverA.user],
        );

        const baseRole = {
          primary: { route: "vercel_ai_gateway", modelId: "openai/gpt-5.2" },
          fallbacks: [],
          reasoning: "high",
          budget: {
            maxInputTokens: 200_000,
            maxOutputTokens: 50_000,
            maxRequestsPerMinute: 20,
            maxUsdMicros: 5_000_000,
          },
          evalGate: { suiteId: "eve-core", minimumScoreBps: 9000 },
        };

        const invalidPolicy = {
          schemaVersion: 1,
          scope: "platform",
          agentRole: "agent",
          reviewRole: "review",
          judgeRole: "agent",
          roles: { agent: baseRole, review: baseRole, judge: baseRole },
          subagentOverrides: {},
        };

        const invalidHash = "a".repeat(64);

        const badDraft = await asCaller(
          db,
          approverA,
          "SELECT public.create_eve_model_policy_draft_for_session($1::uuid, $2::jsonb, $3, $4::uuid) AS id",
          [A, JSON.stringify(invalidPolicy), invalidHash, randomUUID()],
        );

        expect(badDraft.ok, badDraft.message).toBe(true);
        const badPolicyId = String(badDraft.rows[0]?.id);

        const forgedEval = await asCaller(
          db,
          approverA,
          'SELECT public.evaluate_eve_model_policy_draft_for_session($1::uuid, $2::uuid, $3, \'passed\', \'{"status":"passed","checks":[]}\'::jsonb, $4::uuid) AS ok',
          [A, badPolicyId, invalidHash, randomUUID()],
        );

        expect(forgedEval.ok, forgedEval.message).toBe(true);

        const badStored = readOptionalColumn(
          (
            await db.query(
              "SELECT eval_status FROM public.eve_model_policies WHERE id = $1",
              [badPolicyId],
            )
          ).rows[0],
          "eval_status",
        );

        expect(badStored).toBe("failed");

        const activateBad = await asCaller(
          db,
          approverA,
          "SELECT public.activate_eve_model_policy_for_session($1::uuid, $2::uuid, NULL::uuid, $3::uuid) AS ok",
          [A, badPolicyId, randomUUID()],
        );

        expect(activateBad.ok).toBe(false);

        const validPolicy = {
          ...invalidPolicy,
          judgeRole: "judge",
        };

        const validHash = "b".repeat(64);

        const goodDraft = await asCaller(
          db,
          approverA,
          "SELECT public.create_eve_model_policy_draft_for_session($1::uuid, $2::jsonb, $3, $4::uuid) AS id",
          [A, JSON.stringify(validPolicy), validHash, randomUUID()],
        );

        expect(goodDraft.ok, goodDraft.message).toBe(true);
        const goodPolicyId = String(goodDraft.rows[0]?.id);

        const goodEval = await asCaller(
          db,
          approverA,
          'SELECT public.evaluate_eve_model_policy_draft_for_session($1::uuid, $2::uuid, $3, \'failed\', \'{"status":"failed","checks":[]}\'::jsonb, $4::uuid) AS ok',
          [A, goodPolicyId, validHash, randomUUID()],
        );

        expect(goodEval.ok, goodEval.message).toBe(true);
        const malformedHash = "c".repeat(64);

        const malformedDraft = await asCaller(
          db,
          approverA,
          "SELECT public.create_eve_model_policy_draft_for_session($1::uuid, '{}'::jsonb, $2, $3::uuid) AS id",
          [A, malformedHash, randomUUID()],
        );

        expect(malformedDraft.ok).toBe(false);
        expect(malformedDraft.code).toBe("22023");

        const malformedCount = Number(
          readOptionalColumn(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.eve_model_policies WHERE policy_hash = $1",
                [malformedHash],
              )
            ).rows[0],
            "n",
          ),
        );

        expect(malformedCount).toBe(0);

        const attestState = readRows(
          (
            await db.query(
              `SELECT to_regprocedure('public.attest_eve_launch_runtime_for_operator(uuid,uuid,jsonb)') IS NULL AS operator_wrapper_removed,
                    to_regprocedure('platform.attest_eve_launch_runtime(uuid,uuid,jsonb)') IS NULL AS platform_fn_removed,
                    NOT has_function_privilege('authenticated', 'public.attest_eve_launch_runtime(uuid,uuid,uuid,jsonb)', 'EXECUTE') AS authenticated_cannot_attest,
                    has_function_privilege('service_role', 'public.attest_eve_launch_runtime(uuid,uuid,uuid,jsonb)', 'EXECUTE') AS service_role_can_attest`,
            )
          ).rows,
        )[0];

        expect(attestState).toEqual({
          operator_wrapper_removed: true,
          platform_fn_removed: true,
          authenticated_cannot_attest: true,
          service_role_can_attest: true,
        });

        const goodStored = readOptionalColumn(
          (
            await db.query(
              "SELECT eval_status FROM public.eve_model_policies WHERE id = $1",
              [goodPolicyId],
            )
          ).rows[0],
          "eval_status",
        );

        expect(goodStored).toBe("passed");
      }));
  },
);
