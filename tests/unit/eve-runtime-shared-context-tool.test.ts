import { assert, describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import { eveSharedContextResolutionSchema } from "@asym/api/eve/shared-context";
import type { resolveEveSharedContextConflict } from "@asym/api/eve/shared-context";
import { createEveSharedContextTool } from "../../packages/eve-runtime/src/specialists/shared-context-tool";
import {
  bindAdminSnapshotClient,
  clearAdminSnapshotClientForTest,
} from "../../packages/eve-runtime/src/session-client-registry";
import { createFakeSupabaseClient } from "../../packages/api/tests/fixtures/fake-supabase-client";

describe("Eve specialist shared-context tool", () => {
  it("exposes the governed conflict-resolution operation", () => {
    const tool = createEveSharedContextTool("code-review");

    const schema = tool.inputSchema;

    if (!(schema instanceof z.ZodType)) {
      throw new TypeError("Expected the tool's Zod input schema.");
    }

    expect(
      schema.safeParse({
        operation: "resolve",
        resolution: {
          conflictId: "63dd3b1c-3e52-4efc-8cf0-3808cd60f825",
          evidence: [
            {
              kind: "repository",
              reference: "packages/api/src/eve/shared-context/control.ts:133",
            },
          ],
          outcome: "The first claim is supported by the repository evidence.",
          policyId: "eve-shared-context-v1",
          selectedClaimIds: ["2f1ef77e-842e-4820-ae2d-36be8d85db84"],
        },
      }).success,
    ).toBe(true);
  });

  it("executes conflict resolution through the governed root-run path", async () => {
    const resolveConflict = vi.fn<typeof resolveEveSharedContextConflict>(
      async (input) => {
        const decision = await input.authorize({
          action: "resolve",
          targetKey: "shared-context:conflict:conflict-1",
        });

        assert.strictEqual(decision.decision, "allow");

        return {
          ...eveSharedContextResolutionSchema.parse(input.resolution),
          id: "22222222-2222-4222-8222-222222222222",
          tenantId: input.identity.tenantId,
          resolverActorId: input.identity.actorId,
          createdAt: "2026-07-18T09:30:00.000Z",
        };
      },
    );

    const tool = createEveSharedContextTool("code-review", resolveConflict);

    const resolution = {
      conflictId: "63dd3b1c-3e52-4efc-8cf0-3808cd60f825",
      evidence: [
        {
          kind: "repository" as const,
          reference: "packages/api/src/eve/shared-context/control.ts:133",
        },
      ],
      outcome: "The first claim is supported by the repository evidence.",
      policyId: "eve-shared-context-v1",
      selectedClaimIds: ["2f1ef77e-842e-4820-ae2d-36be8d85db84"],
    };

    const tenantId = "11111111-1111-4111-8111-111111111111";

    const current = {
      principalId: "verified",
      principalType: "user",
      authenticator: "asym-supabase-admin",
      attributes: {
        tenantId,
        profileId: "profile-1",
        role: "admin",
        membershipRoles: ["staff"],
        tenantAdmin: "true",
      },
    };

    const claims: string[] = [];
    const failures: unknown[] = [];
    const consultPolicy = vi.fn();

    const client = createFakeSupabaseClient(async (input, init) => {
      try {
        const request = new Request(input, init);
        assert.strictEqual(request.method, "POST");
        const body: unknown = await request.json();

        if (
          request.url ===
          "https://example.supabase.co/rest/v1/rpc/claim_eve_session_ownership_for_session"
        ) {
          const claim = z
            .object({
              p_tenant_id: z.literal(tenantId),
              p_session_id: z.string(),
              p_initiator_type: z.literal("authenticated_admin"),
            })
            .strict()
            .parse(body);

          claims.push(claim.p_session_id);

          return new Response(null, { status: 204 });
        }

        assert.strictEqual(
          request.url,
          "https://example.supabase.co/rest/v1/rpc/consult_eve_runtime_budget_for_session",
        );

        const consult = z
          .object({
            p_tenant_id: z.literal(tenantId),
            p_action_id: z.string(),
            p_session_id: z.string(),
            p_target_key: z.string(),
            p_decision_id: z.uuid(),
            p_audit_id: z.uuid(),
          })
          .strict()
          .parse(body);

        consultPolicy({
          actionId: consult.p_action_id,
          sessionId: consult.p_session_id,
          targetKey: consult.p_target_key,
        });

        return Response.json({
          actionId: consult.p_action_id,
          decision: "allow",
          reason: "operational_policy_allowed",
          trustZone: "engineering",
          writeClass: "operational",
        });
      } catch (error) {
        failures.push(error);
        throw error;
      }
    });

    bindAdminSnapshotClient(current, {
      client,
      tenantId,
      userId: current.principalId,
    });
    onTestFinished(() => {
      clearAdminSnapshotClientForTest(current);
      assert.deepStrictEqual(failures, []);
    });

    function unexpectedCapability(): never {
      throw new Error("Conflict resolution must stay in the session");
    }

    const context = {
      session: {
        auth: { current, initiator: null },
        id: "session-child",
        turn: { id: "turn-child", sequence: 1 },
        parent: {
          rootSessionId: "session-root",
          sessionId: "session-parent",
          callId: "parent-call",
          turn: { id: "turn-parent", sequence: 1 },
        },
      },
      callId: "resolve-conflict",
      toolName: "shared_context",
      abortSignal: new AbortController().signal,
      getSandbox: unexpectedCapability,
      getSkill: unexpectedCapability,
      getToken: unexpectedCapability,
      requireAuth: unexpectedCapability,
    };

    const productionTool = createEveSharedContextTool("code-review");
    await expect(
      productionTool.execute(
        { operation: "resolve", resolution },
        {
          ...context,
          session: {
            ...context.session,
            auth: {
              current: { ...current, authenticator: "fixture", attributes: {} },
              initiator: null,
            },
          },
        },
      ),
    ).rejects.toThrow("Eve specialist identity could not be verified.");
    expect(claims).toEqual([]);
    expect(consultPolicy).not.toHaveBeenCalled();

    await tool.execute({ operation: "resolve", resolution }, context);

    expect(claims).toEqual(["session-root", "session-child"]);
    expect(resolveConflict).toHaveBeenCalledWith(
      expect.objectContaining({
        accountableRunId: "session-root",
        resolution,
      }),
    );

    expect(consultPolicy).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        actionId: "engineering.shared_context.resolve",
        sessionId: "session-child",
        targetKey: "shared-context:conflict:conflict-1",
      }),
    );
  });
});
