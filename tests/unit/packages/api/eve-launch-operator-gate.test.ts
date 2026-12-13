import { describe, expect, it, vi } from "vitest";

import {
  closeEveLaunchCanary,
  grantEveLaunchPermission,
  reviewEveLaunchManifest,
} from "../../../../packages/api/src/eve/launch-readiness/control";

import type { RequestSessionClient } from "../../../../packages/api/src/shared/request-session-client";
import type { AuthenticatedContext } from "@asym/auth/context";

/**
 * AL-2675 (WP2c, part 1) gated Eve's platform launch steps on the shared
 * operator check. AL-2681 (Eve human commands, C) runs each step as a platform
 * command on the caller's own session: the database makes the operator and
 * second-factor tests itself, and takes the organization from the request and
 * the actor from the session, so no step sends either.
 */
const TENANT = "43700000-0000-4000-8000-000000000001";
const PROFILE = "43700000-0000-4000-8000-000000000002";

function auth(role: string): AuthenticatedContext {
  return {
    userId: "verified-user-1",
    email: "operator@example.test",
    tenantId: TENANT,
    role,
    memberships: [],
    profileId: PROFILE,
    isAuthenticated: true,
  } as AuthenticatedContext;
}

const grant = (
  role: string,
  platformOperator?: boolean,
  answer: { data: unknown; error: unknown } = {
    data: { profileId: PROFILE },
    error: null,
  },
) => {
  const rpc = vi.fn().mockResolvedValue(answer);

  return {
    rpc,
    run: grantEveLaunchPermission({
      auth: auth(role),
      enabled: true,
      permission: "release.review",
      platformOperator,
      profileId: "43700000-0000-4000-8000-000000000009",
      reason: "Release reviewer for the canary",
      sessionClient: { rpc } as unknown as RequestSessionClient,
    }),
  };
};

describe("Eve launch steps of the platform (WP2c, then AL-2681 C)", () => {
  it.each([
    ["a tenant administrator", "admin", undefined],
    [
      "a super_admin role name the check did not confirm",
      "super_admin",
      undefined,
    ],
    ["anyone the check refused", "admin", false],
  ] as const)(
    "refuses launch permissions to %s, before any database call",
    async (_who, role, platformOperator) => {
      const { rpc, run } = grant(role, platformOperator);
      await expect(run).rejects.toMatchObject({ status: 403 });
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it("grants launch permissions for a confirmed operator through the platform command, naming only the grant", async () => {
    const { rpc, run } = grant("admin", true);
    await expect(run).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith("grant_eve_launch_permission", {
      p_profile_id: "43700000-0000-4000-8000-000000000009",
      p_permission: "release.review",
      p_enabled: true,
      p_reason: "Release reviewer for the canary",
    });
  });

  it("sends a review through the platform command, naming only the review", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        createdAt: "2026-11-19T00:00:00.000Z",
        decision: "approved",
        manifestId: "43700000-0000-4000-8000-000000000006",
        reviewerProfileId: PROFILE,
        reviewerRole: "release",
        summary: "Looks ready.",
      },
      error: null,
    });

    await reviewEveLaunchManifest({
      auth: auth("admin"),
      decision: "approved",
      manifestId: "43700000-0000-4000-8000-000000000006",
      reviewerRole: "release",
      summary: "Looks ready.",
      sessionClient: { rpc } as unknown as RequestSessionClient,
    });
    expect(rpc).toHaveBeenCalledWith("review_eve_launch_manifest", {
      p_manifest_id: "43700000-0000-4000-8000-000000000006",
      p_reviewer_role: "release",
      p_decision: "approved",
      p_summary: "Looks ready.",
    });
  });

  it.each([
    [
      "the guard's refusal",
      {
        code: "42501",
        message: "platform: the caller is not a platform operator",
      },
      403,
    ],
    [
      "a missing grant",
      { code: "42501", message: "eve_launch_review_permission_required" },
      403,
    ],
    [
      "another organization's launch",
      { code: "P0002", message: "missing_eve_launch_record" },
      404,
    ],
    [
      "a changed state",
      { code: "40001", message: "stale_eve_governance_state" },
      409,
    ],
    [
      "an unready launch",
      { code: "55000", message: "eve_launch_not_ready" },
      409,
    ],
    [
      "an invalid request",
      { code: "22023", message: "invalid_eve_launch_canary" },
      400,
    ],
    [
      "an expired session",
      { code: "42501", hint: "SESSION_EXPIRED", message: "x" },
      401,
    ],
  ])("answers %s with %s", async (_label, error, status) => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error });
    await expect(
      closeEveLaunchCanary({
        auth: auth("admin"),
        launchId: "43700000-0000-4000-8000-000000000007",
        reason: "Canary observed.",
        results: {
          state_visible: true,
          trigger_gate_current: true,
          audit_recorded: true,
          budget_enforced: true,
          notification_safe: true,
          non_destructive_canary: true,
        },
        status: "completed",
        sessionClient: { rpc } as unknown as RequestSessionClient,
      }),
    ).rejects.toMatchObject({ status });
  });
});
