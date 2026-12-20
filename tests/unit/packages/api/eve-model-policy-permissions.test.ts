import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { jsonObjectSchema } from "../../../../packages/database/types/json";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthenticatedContext } from "@asym/auth/context";

function permissionClient(
  granted: boolean,
  insertError: { message: string } | null = null,
) {
  const grants = vi.fn();
  const insert = vi.fn();

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    if (pathname === "/rest/v1/eve_ai_settings_grants") {
      grants(Object.fromEntries(searchParams));

      return Response.json(granted ? [{ id: "grant_1" }] : []);
    }

    if (pathname !== "/rest/v1/eve_audit_events" || init?.method !== "POST") {
      throw new Error(`Unexpected policy request ${pathname}`);
    }

    insert(await parsePostgrestJsonBody(init, jsonObjectSchema));

    return insertError
      ? Response.json(insertError, { status: 403 })
      : new Response(null, { status: 201 });
  });

  return { client, grants, insert };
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
  };
}

describe("Eve model-policy permission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Rewritten by AL-2675 (WP2c, part 1): the platform gate was the
  // `super_admin` role name; it is the shared operator check's result now.
  it("lets a confirmed platform operator manage settings without a redundant grant lookup", async () => {
    const { client, grants } = permissionClient(false);

    const { canManageEveModelPolicy } =
      await import("../../../../packages/api/src/eve/model-policy/permissions");

    await expect(
      canManageEveModelPolicy({
        auth: auth("admin"),
        platformOperator: true,
        supabaseAdmin: client,
      }),
    ).resolves.toBe(true);
    expect(grants).not.toHaveBeenCalled();
  });

  it("gives a super_admin role name nothing without the operator check or a grant", async () => {
    const { client, grants } = permissionClient(false);

    const { canManageEveModelPolicy } =
      await import("../../../../packages/api/src/eve/model-policy/permissions");

    await expect(
      canManageEveModelPolicy({
        auth: auth("super_admin"),
        supabaseAdmin: client,
      }),
    ).resolves.toBe(false);
    expect(grants).toHaveBeenCalledOnce();
  });

  it("recognizes an app-owned dedicated grant for a general admin", async () => {
    const { client, grants } = permissionClient(true);

    const { canManageEveModelPolicy } =
      await import("../../../../packages/api/src/eve/model-policy/permissions");

    await expect(
      canManageEveModelPolicy({ auth: auth("admin"), supabaseAdmin: client }),
    ).resolves.toBe(true);
    expect(grants).toHaveBeenCalledWith({
      select: "id",
      profile_id: "eq.00000000-0000-4000-8000-000000000002",
      tenant_id: "eq.00000000-0000-4000-8000-000000000003",
      permission: "eq.ai.settings.manage",
      is_active: "eq.true",
    });
  });

  it("refuses a general admin without the grant and records the attempt", async () => {
    const { client, insert } = permissionClient(false);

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

    const requiredPermission: unknown =
      expect.stringContaining("ai.settings.manage");

    const operatorDecision: unknown = expect.stringContaining(
      "a confirmed platform operator",
    );

    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "model_policy.permission_denied",
        result: "blocked",
        target: "model_policy:candidate",
        identity_mode: "admin",
        change_summary: '{"stateChanged":false}',
        evidence_summary: requiredPermission,
        decision_summary: operatorDecision,
      }),
    );
  });

  it("still refuses with 403 when the denial audit write itself fails", async () => {
    const { client, insert } = permissionClient(false, {
      message: "insert_denied",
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
