import { generateKeyPairSync } from "node:crypto";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";
import { createFakeSupabaseClient } from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import strictMerge from "../../../../packages/eve-runtime/agent/tools/github_strict_auto_merge";
import {
  bindAdminSessionClient,
  clearBoundAdminSessionClientsForTest,
  registerGithubWorkerAdminClientProvider,
} from "../../../../packages/eve-runtime/src/session-client-registry";
import { createEveSharedContextTool } from "../../../../packages/eve-runtime/src/specialists/shared-context-tool";
import { completeReviewTurn } from "../../helpers/eve-review-turn";
import { toolContext } from "../../helpers/eve-sandbox";
import { eveSession } from "../../helpers/eve-session";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  eveOrg,
  inTx,
  verifiedOperator,
} from "../issue-2681/eve-human-commands-harness";
import { eveDatabase } from "./eve-database";

vi.hoisted(() => {
  vi.stubEnv("EVE_GITHUB_CONNECT_UID", undefined);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-role-key");
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the Eve run database",
  () => {
    expect(ADMIN_URL).toBeTruthy();
  },
);

const root = eveSession();
const child = eveSession(1);
const provenance = { kind: "repository", reference: "docs/guide.md" } as const;

const write = {
  schemaVersion: 1 as const,
  category: "finding" as const,
  fieldPath: "review_docs",
  value: "Documented",
  provenance,
  evidence: [provenance],
  confidenceBps: 9000,
  risk: "low" as const,
  relationship: "independent" as const,
  relatedClaimIds: [],
};

describe.skipIf(!ADMIN_URL)("Eve runtime identifiers", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterEach(() => {
    clearBoundAdminSessionClientsForTest();
    registerGithubWorkerAdminClientProvider(null);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  afterAll(() => db.end());

  async function fixture(mode: "service" | "admin") {
    const tenant = await eveOrg(db, "runtime");
    const operator = await verifiedOperator(db, tenant);
    const admin = mode === "admin";
    const { respond, refusals } = eveDatabase(db, admin ? operator : null);
    const client = createFakeSupabaseClient(respond);
    await db.query(`UPDATE public.eve_governance_state SET release_enabled=true,
      emergency_off=false, policy_status='ready', kill_switch_state=kill_switch_state ||
      '{"all_automation":false,"active_runs":false,"github_actions":false,"production_writes":false,"force_approval":false,"dynamic_workflows":false}'::jsonb WHERE id='global'`);

    if (admin) {
      bindAdminSessionClient({
        client,
        sessionId: root.id,
        tenantId: tenant,
        userId: operator.user,
      });
    } else {
      vi.stubEnv("EVE_GITHUB_TENANT_ID", tenant);
      vi.stubEnv("EVE_GITHUB_ACTOR_PROFILE_ID", operator.user);
      registerGithubWorkerAdminClientProvider(async () => client);
    }

    const context = toolContext(
      "shared_context",
      undefined,
      admin
        ? {
            authenticator: "asym-supabase-admin",
            principalId: operator.user,
            principalType: "user",
            attributes: {
              tenantId: tenant,
              profileId: operator.user,
              role: "admin",
              membershipRoles: ["staff"],
              tenantAdmin: "true",
            },
          }
        : undefined,
    );

    const specialist = {
      ...context,
      session: {
        ...context.session,
        ...child,
        parent: {
          rootSessionId: root.id,
          sessionId: root.id,
          turn: root.turn,
          callId: "parent-call",
        },
      },
    };

    const tool = createEveSharedContextTool("code-review");

    const execute = (request: Parameters<typeof tool.execute>[0]) =>
      tool.execute(request, specialist);

    return { tenant, execute, respond, refusals };
  }

  it.each(["admin", "service"] as const)(
    "audits %s claims, rejected values, conflicts and resolutions",
    (mode) =>
      inTx(db, async () => {
        const { tenant, execute, refusals } = await fixture(mode);
        const first = await execute({ operation: "write", write });

        const saved = await db.query(
          "SELECT id,accountable_run_id FROM public.eve_shared_context_claims WHERE tenant_id=$1",
          [tenant],
        );

        expect(refusals).toEqual([]);
        const { id } = z.object({ id: z.uuid() }).parse(first);
        expect(saved.rows).toEqual([{ id, accountable_run_id: root.id }]);
        await expect(
          execute({
            operation: "write",
            write: { ...write, value: { secret: "omit-this" } },
          }),
        ).rejects.toThrow("Sensitive content");
        await execute({
          operation: "write",
          write: {
            ...write,
            value: "Missing",
            relationship: "contradicts",
            relatedClaimIds: [id],
          },
        });
        const snapshot = await execute({ operation: "read" });

        const [conflict] = z
          .object({ conflicts: z.tuple([z.object({ id: z.uuid() })]) })
          .parse(snapshot).conflicts;

        await execute({
          operation: "resolve",
          resolution: {
            conflictId: conflict.id,
            selectedClaimIds: [id],
            evidence: [provenance],
            policyId: "eve-shared-context-v1",
            outcome: "Documentation verified.",
          },
        });
        expect(refusals).toEqual([]);

        const events = await db.query(
          `SELECT action,result,run_id,evidence_summary::jsonb as evidence FROM public.eve_audit_events
      WHERE tenant_id=$1 AND action LIKE 'shared_context.%' ORDER BY action,result`,
          [tenant],
        );

        const base = { run_id: null, evidence: { rootSessionId: root.id } };
        expect(events.rows).toMatchObject([
          {
            ...base,
            action: "shared_context.conflict_created",
            result: "succeeded",
          },
          {
            ...base,
            action: "shared_context.conflict_resolved",
            result: "succeeded",
          },
          { ...base, action: "shared_context.write", result: "blocked" },
          { ...base, action: "shared_context.write", result: "succeeded" },
        ]);
        expect(JSON.stringify(events.rows)).not.toContain("omit-this");
      }),
  );

  it("warns that retrying after an audit outage appends another claim", () =>
    inTx(db, async () => {
      const { tenant, execute } = await fixture("service");
      await db.query(
        "REVOKE INSERT ON public.eve_audit_events FROM service_role",
      );

      const attempt = () => execute({ operation: "write", write });

      await expect(attempt()).rejects.toThrow(
        "claim was stored but not audited",
      );
      await db.query("GRANT INSERT ON public.eve_audit_events TO service_role");
      await attempt();

      const claims = await db.query(
        "SELECT DISTINCT id FROM public.eve_shared_context_claims WHERE tenant_id=$1",
        [tenant],
      );

      expect(claims.rows).toHaveLength(2);
    }));

  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { format: "pem", type: "pkcs8" },
    publicKeyEncoding: { format: "pem", type: "spki" },
  });

  it.each([
    { change: "session", next: { session: child } },
    { change: "turn", next: { session: eveSession(0, 1) } },
    { change: "head", next: { headSha: "b".repeat(40) } },
    { change: "pull request", next: { pullRequestNumber: 431 } },
    { change: "repository", next: { repo: "other" } },
  ])(
    "posts once on replay and records a new marker and run for a different $change",
    ({ next }) =>
      inTx(db, async () => {
        const { respond, refusals, tenant } = await fixture("service");
        vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-role-key");
        vi.stubEnv("GITHUB_APP_ID", "12345");
        vi.stubEnv("GITHUB_APP_PRIVATE_KEY", privateKey);
        const reviews: { body: string }[] = [];
        vi.stubGlobal(
          "fetch",
          async (input: RequestInfo | URL, init?: RequestInit) => {
            const request = new Request(input, init);
            const { hostname, pathname } = new URL(request.url);

            if (hostname !== "api.github.com") {
              return await respond(request);
            }

            if (pathname.endsWith("/access_tokens")) {
              return Response.json(
                {
                  token: "fixture",
                  expires_at: new Date().toISOString(),
                },
                { status: 201 },
              );
            }

            if (pathname.endsWith("/files")) {
              return Response.json([{ filename: "docs/guide.md" }]);
            }

            assert.isTrue(pathname.endsWith("/reviews"));

            if (request.method === "POST") {
              reviews.push(
                z.object({ body: z.string() }).parse(await request.json()),
              );

              return Response.json({ id: reviews.length });
            }

            return Response.json(reviews);
          },
        );
        await completeReviewTurn();
        expect(refusals).toEqual([]);
        expect(reviews).toHaveLength(1);
        await completeReviewTurn();
        expect(reviews).toHaveLength(1);
        await completeReviewTurn(next);
        expect(refusals).toEqual([]);

        const markers = reviews.map(({ body }) =>
          z.uuid().parse(/<!-- eve:run:(.*?) -->/u.exec(body)?.[1]),
        );

        expect(markers).toHaveLength(2);
        expect(new Set(markers).size).toBe(2);

        const records = await db.query(
          `SELECT r.id,r.status,array_agg(e.result ORDER BY e.result) AS results FROM public.eve_run_summaries r JOIN public.eve_audit_events e ON e.run_id=r.id WHERE e.tenant_id=$1 AND e.action='github.review.publish' GROUP BY r.id`,
          [tenant],
        );

        expect(records.rows).toHaveLength(2);

        for (const [index, id] of markers.entries()) {
          expect(records.rows).toContainEqual({
            id,
            status: "completed",
            results:
              index === 0
                ? ["started", "started", "succeeded", "succeeded"]
                : ["started", "succeeded"],
          });
        }
      }),
  );

  it("keeps strict merge attempts from different sessions in separate runs", () =>
    inTx(db, async () => {
      const { refusals, tenant } = await fixture("service");
      await db.query(
        "UPDATE public.eve_governance_state SET release_enabled=false WHERE id='global'",
      );
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected network access");
      });

      const context = toolContext("github_strict_auto_merge", undefined, {
        authenticator: "github-webhook",
        principalId: "github:42",
        principalType: "user",
        attributes: { repository: "Asymmetric-al/core", installation_id: "42" },
      });

      const resolve = strictMerge.events["step.started"];
      assert.isDefined(resolve);

      for (const session of [root, root, child]) {
        const ctx = { ...context, session: { ...context.session, ...session } };

        const tool = await resolve(
          {},
          { session: ctx.session, channel: {}, messages: [] },
        );

        if (!tool?.execute) {
          throw new Error("Expected the strict merge tool.");
        }

        await tool.execute(
          { pullRequestNumber: 430, expectedHeadSha: "a".repeat(40) },
          ctx,
        );
      }

      expect(refusals).toEqual([]);

      const runs = await db.query(
        `SELECT DISTINCT r.id FROM public.eve_run_summaries r JOIN public.eve_audit_events e ON e.run_id=r.id WHERE e.tenant_id=$1 AND r.action='github.strict_auto_merge'`,
        [tenant],
      );

      expect(runs.rows).toHaveLength(2);
    }));
});
