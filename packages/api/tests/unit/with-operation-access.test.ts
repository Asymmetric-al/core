/**
 * AL-2675 (WP2a sweep): `withOperation` gates on a registry capability, the
 * tenant-administrator flag or a membership class. The real gate functions
 * run; only the verified session and the admin client are stubbed.
 */
import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { withOperation } from "../../src/shared/with-operation";

import type * as AuthModule from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import type { AuthMembership } from "@asym/auth/permissions";

const invalidInputErrorSchema = z.strictObject({
  error: z.string(),
  code: z.string(),
  requestId: z.string(),
});

const h = vi.hoisted(() => ({ auth: vi.fn() }));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: h.auth,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: vi.fn(() => ({ client: {}, error: null })),
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: vi.fn(() => ({})),
}));

vi.mock("../../src/shared/request-session-client", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/shared/request-session-client")
  >()),
  createRequestSessionClient: vi.fn(async () => ({})),
}));

const TENANT = "00000000-0000-4000-8000-0000000000a1";

function context(membership: Partial<AuthMembership> | null): AuthContext {
  const memberships: AuthMembership[] = membership
    ? [
        {
          tenantId: TENANT,
          role: "staff",
          staffRole: "development",
          isActive: true,
          isTenantAdmin: false,
          ...membership,
        },
      ]
    : [];

  return {
    userId: "00000000-0000-4000-8000-0000000000b1",
    email: null,
    tenantId: TENANT,
    role: membership?.isTenantAdmin ? "admin" : (membership?.role ?? "staff"),
    assignment: membership
      ? {
          assignmentId: "00000000-0000-4000-8000-000000000001",
          tenantId: TENANT,
          userId: "00000000-0000-4000-8000-0000000000b1",
          membershipRole: membership.role ?? "staff",
          staffRole:
            membership.staffRole === undefined
              ? "development"
              : membership.staffRole,
          isTenantAdmin: membership.isTenantAdmin ?? false,
          revision: "1",
        }
      : null,
    memberships,
    profileId: "00000000-0000-4000-8000-0000000000c1",
    isAuthenticated: true,
  };
}

const request = () =>
  new NextRequest("https://admin.example.test/api/x", {
    headers: { cookie: "__Host-sb-127-auth-token=test-session" },
  });

const ok = vi.fn(async () => NextResponse.json({ ok: true }));

async function status(
  options: Parameters<typeof withOperation>[1],
  auth: AuthContext,
) {
  h.auth.mockResolvedValue(auth);

  return (await withOperation(ok, options)(request())).status;
}

beforeEach(() => vi.clearAllMocks());

describe("withOperation access options (AL-2675)", () => {
  it("does not run the caller handler without a resolved assignment", async () => {
    await expect(status({}, context(null))).resolves.toBe(403);
    expect(ok).not.toHaveBeenCalled();
  });

  it("capability: admits a holder and refuses a row whose bundle lacks it", async () => {
    const gate = { capability: "contributions.apply_corrections" } as const;
    await expect(status(gate, context({ staffRole: "finance" }))).resolves.toBe(
      200,
    );
    await expect(
      status(gate, context({ staffRole: "mobilizer" })),
    ).resolves.toBe(403);
    await expect(
      status(gate, context({ role: "donor", staffRole: null })),
    ).resolves.toBe(403);
  });

  it("tenantAdministrator: admits only the flagged staff row", async () => {
    const gate = { tenantAdministrator: true } as const;
    await expect(status(gate, context({ isTenantAdmin: true }))).resolves.toBe(
      200,
    );
    await expect(status(gate, context({ isTenantAdmin: false }))).resolves.toBe(
      403,
    );
  });

  it("roleClasses: admits a live membership of a listed class", async () => {
    const gate = { roleClasses: ["donor", "staff"] } as const;
    await expect(
      status(gate, context({ role: "donor", staffRole: null })),
    ).resolves.toBe(200);
    await expect(status(gate, context({}))).resolves.toBe(200);
    await expect(
      status(gate, context({ role: "missionary", staffRole: null })),
    ).resolves.toBe(403);
  });

  it("an unauthenticated caller gets 401 under every option", async () => {
    const anonymous: AuthContext = {
      ...context(null),
      isAuthenticated: false,
      userId: null,
      role: null,
    };

    for (const gate of [
      { capability: "admin.dashboard.access" as const },
      { tenantAdministrator: true as const },
      { roleClasses: ["staff" as const] },
    ]) {
      await expect(status(gate, anonymous)).resolves.toBe(401);
    }

    expect(ok).not.toHaveBeenCalled();
  });
});

describe("authenticated mutation admission", () => {
  it.each(["admin", "donor", "missionary"])(
    "verifies browser writes on %s",
    async (surface) => {
      h.auth.mockResolvedValue(context({}));
      const origin = `https://${surface}.example.test`;

      const submit = (headers: Record<string, string>, body?: string) =>
        withOperation(ok)(
          new NextRequest(`${origin}/api/example`, {
            method: "PATCH",
            headers: { authorization: "Bearer example", ...headers },
            body,
          }),
        );

      expect(
        (
          await submit(
            {
              origin,
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
            },
            "{}",
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await submit(
            {
              origin: "https://other.example.test",
              "content-type": "application/json",
            },
            "{}",
          )
        ).status,
      ).toBe(403);
      expect(
        (await submit({ origin, "sec-fetch-site": "same-site" })).status,
      ).toBe(403);
      const wrongType = await submit({ "content-type": "text/plain" }, "{}");
      expect(wrongType.status).toBe(415);
      expect(wrongType.headers.get("cache-control")).toBe("no-store");

      const wrongTypeBody = invalidInputErrorSchema.parse(
        await wrongType.json(),
      );

      expect(wrongTypeBody).toEqual({
        error: "Check the form and try again.",
        code: "INVALID_INPUT",
        requestId: wrongTypeBody.requestId,
      });
      const untyped = await submit({}, "{}");
      expect(untyped.status).toBe(415);
      await expect(untyped.json()).resolves.toMatchObject({
        code: "INVALID_INPUT",
      });
      expect((await submit({})).status).toBe(200);
    },
  );
});
