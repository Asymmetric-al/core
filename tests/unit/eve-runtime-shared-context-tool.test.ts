import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { resolveEveSharedContextConflict } from "@asym/api/eve/shared-context";
import { createEveSharedContextTool } from "../../packages/eve-runtime/src/specialists/shared-context-tool";

type ConflictRequest = Parameters<typeof resolveEveSharedContextConflict>[0];

type ContextAction = Parameters<ConflictRequest["authorize"]>[0];

const mocks = vi.hoisted(() => ({
  sessionClient: { from: vi.fn(), rpc: vi.fn() },
  claimSession: vi.fn(async () => undefined),
  consultPolicy: vi.fn(async () => ({ decision: "allow" })),
  resolveConflict:
    vi.fn<
      (input: {
        authorize: (
          action: Pick<ContextAction, "targetKey">,
        ) => Promise<{ decision: string }>;
      }) => Promise<{ resolved: boolean }>
    >(),
}));

vi.mock("@asym/api/eve/approval-budget", () => ({
  executeEveRuntimePolicyConsult: mocks.consultPolicy,
}));

vi.mock("@asym/api/eve/shared-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/api/eve/shared-context")>()),
  resolveEveSharedContextConflict: mocks.resolveConflict,
}));

vi.mock("../../packages/eve-runtime/src/session-client-registry", () => ({
  resolveEveRuntimeDbAccess: async () => ({
    kind: "session",
    identity: {
      actorId: "eve-specialist:code-review",
      actorRole: "specialist",
      identityMode: "service",
      initiatorId: "profile-1",
      initiatorType: "profile",
      tenantId: "tenant-1",
    },
    sessionClient: mocks.sessionClient,
    tenantId: "tenant-1",
  }),
}));

vi.mock("../../packages/eve-runtime/src/specialists/identity", () => ({
  claimEveSpecialistSession: mocks.claimSession,
  resolveEveSpecialistIdentity: () => ({
    actorId: "eve-specialist:code-review",
    actorRole: "specialist",
    identityMode: "service",
    initiatorId: "profile-1",
    initiatorType: "profile",
    tenantId: "tenant-1",
  }),
}));

describe("Eve specialist shared-context tool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveConflict.mockImplementation(async (input) => {
      await input.authorize({
        targetKey: "shared-context:conflict:conflict-1",
      });

      return { resolved: true };
    });
  });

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
    const tool = createEveSharedContextTool("code-review");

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

    const current = {
      actorId: "verified",
      principalId: "verified",
      principalType: "user",
      authenticator: "fixture",
      attributes: {},
    };

    function unexpectedCapability(): never {
      throw new Error("Conflict resolution must stay in the session");
    }

    await tool.execute(
      { operation: "resolve", resolution },
      {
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
      },
    );

    expect(mocks.resolveConflict).toHaveBeenCalledWith(
      expect.objectContaining({
        accountableRunId: "session-root",
        resolution,
      }),
    );
    expect(mocks.consultPolicy).toHaveBeenCalledWith(
      expect.objectContaining({
        actionId: "engineering.shared_context.resolve",
        sessionId: "session-child",
        targetKey: "shared-context:conflict:conflict-1",
      }),
    );
  });
});
