import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthenticatedContext } from "@asym/auth/context";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const hasGrantMock = vi.fn();

vi.mock("../../../../packages/api/src/eve/model-policy/store", () => ({
  hasEveAiSettingsGrant: hasGrantMock,
}));

function createPermissionClient() {
  return createClient("https://example.test", "unit-test", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async () => {
        throw new Error("Unexpected database request");
      },
    },
  });
}

function createAuditInsertClient(insertResult: {
  error: { message: string } | null;
}) {
  const insert = vi.fn().mockResolvedValue(insertResult);

  const client = {
    from: vi.fn().mockReturnValue({ insert }),
  } as unknown as AdminSupabaseClient;

  return { client, insert };
}

function auth(role: "admin" | "super_admin"): AuthenticatedContext {
  return {
    userId: "user_1",
    email: "admin@example.com",
    tenantId: "00000000-0000-4000-8000-000000000003",
    role,
    memberships: [],
    profileId: "00000000-0000-4000-8000-000000000002",
    isAuthenticated: true,
  } as AuthenticatedContext;
}

describe("Eve model-policy permission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Rewritten by AL-2675 (WP2c, part 1): the platform gate was the
  // `super_admin` role name; it is the shared operator check's result now.
  it("lets a confirmed platform operator manage settings without a redundant grant lookup", async () => {
    const { canManageEveModelPolicy } =
      await import("../../../../packages/api/src/eve/model-policy/permissions");

    await expect(
      canManageEveModelPolicy({
        auth: auth("admin"),
        platformOperator: true,
        supabaseAdmin: createPermissionClient(),
      }),
    ).resolves.toBe(true);
    expect(hasGrantMock).not.toHaveBeenCalled();
  });

  it("gives a super_admin role name nothing without the operator check or a grant", async () => {
    hasGrantMock.mockResolvedValue(false);

    const { canManageEveModelPolicy } =
      await import("../../../../packages/api/src/eve/model-policy/permissions");

    await expect(
      canManageEveModelPolicy({
        auth: auth("super_admin"),
        supabaseAdmin: createPermissionClient(),
      }),
    ).resolves.toBe(false);
    expect(hasGrantMock).toHaveBeenCalledOnce();
  });

  it("recognizes an app-owned dedicated grant for a general admin", async () => {
    hasGrantMock.mockResolvedValue(true);

    const { canManageEveModelPolicy } =
      await import("../../../../packages/api/src/eve/model-policy/permissions");

    const client = createPermissionClient();

    await expect(
      canManageEveModelPolicy({ auth: auth("admin"), supabaseAdmin: client }),
    ).resolves.toBe(true);
    expect(hasGrantMock).toHaveBeenCalledWith({
      supabaseAdmin: client,
      profileId: "00000000-0000-4000-8000-000000000002",
      tenantId: "00000000-0000-4000-8000-000000000003",
    });
  });

  it("refuses a general admin without the grant and records the attempt", async () => {
    hasGrantMock.mockResolvedValue(false);
    const { client, insert } = createAuditInsertClient({ error: null });

    const { assertEveModelPolicyPermission } =
      await import("../../../../packages/api/src/eve/model-policy/permissions");

    await expect(
      assertEveModelPolicyPermission({
        action: "activate",
        auth: auth("admin"),
        supabaseAdmin: client,
        target: "model_policy:candidate",
      }),
    ).rejects.toMatchObject({
      status: 403,
      message: "Forbidden: requires ai.settings.manage",
    });
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "model_policy.permission_denied",
        result: "blocked",
        target: "model_policy:candidate",
        identity_mode: "admin",
        change_summary: '{"stateChanged":false}',
        evidence_summary: expect.stringContaining("ai.settings.manage"),
        decision_summary: expect.stringContaining(
          "a confirmed platform operator",
        ),
      }),
    );
  });

  it("still refuses with 403 when the denial audit write itself fails", async () => {
    hasGrantMock.mockResolvedValue(false);

    const { client, insert } = createAuditInsertClient({
      error: { message: "insert_denied" },
    });

    const { assertEveModelPolicyPermission } =
      await import("../../../../packages/api/src/eve/model-policy/permissions");

    await expect(
      assertEveModelPolicyPermission({
        action: "activate",
        auth: auth("admin"),
        supabaseAdmin: client,
        target: "model_policy:candidate",
      }),
    ).rejects.toMatchObject({
      status: 403,
      message: "Forbidden: requires ai.settings.manage",
    });
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "model_policy.permission_denied",
        result: "blocked",
        target: "model_policy:candidate",
        identity_mode: "admin",
      }),
    );
  });
});
