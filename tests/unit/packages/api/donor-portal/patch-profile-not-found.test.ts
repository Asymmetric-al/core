import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

type RpcError = { code?: string; hint?: string; message: string };

const m = vi.hoisted(() => ({
  ctx: {} as Row,
  calls: [] as Row[],
  updateError: null as null | RpcError,
  refresh: vi.fn(),
}));

function fakeSession() {
  return {
    rpc: async (fn: string, args: Row) => {
      if (fn !== "update_donor_portal_profile") {
        throw new Error(`Unexpected rpc ${fn}`);
      }

      m.calls.push(args);

      return { data: null, error: m.updateError };
    },
  };
}

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    createRequestSessionClient: async () => fakeSession(),
  }),
);

vi.mock("@asym/auth/context", () => ({
  getAuthContext: async () => m.ctx,
  requestScopeOf: (ctx: Row) => ({
    tenantId: ctx.tenantId,
    assignmentId: "assignment-1",
  }),
  requireAuth: () => undefined,
  requireRole: () => undefined,
  requireCapability: () => undefined,
  requireTenantAdministrator: () => undefined,
  requireRoleClass: () => undefined,
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: () => ({ log: async () => undefined }),
}));

vi.mock("../../../../../packages/api/src/cms/public/site", () => ({
  readOrganizationGivingHost: async () => "giving.example.test",
}));

vi.mock("../../../../../packages/api/src/donor-portal/service", () => ({
  resolveDonorPortalContext: async () => ({
    profile: { id: "p-1", avatar_url: null },
    donor: { id: "d-1", avatar_url: null },
  }),
  getDonorPortalSnapshot: m.refresh,
}));

import { PATCH } from "../../../../../packages/api/src/donor-portal";

const T = "aaaaaaaa-0000-4000-8000-00000000000a";
const U = "dddddddd-0000-4000-8000-00000000000d";

async function patch(body: Row) {
  m.ctx = { userId: U, tenantId: T, profileId: "p-1", role: "donor" };

  const res = await PATCH(
    new NextRequest("https://app.test/api/donor/portal", {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer test-token",
      },
      body: JSON.stringify(body),
    }),
  );

  return { status: res.status, body: (await res.json()) as Row };
}

beforeEach(() => {
  m.calls = [];
  m.updateError = null;
  m.refresh.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("a donor profile save for a login whose profile row is gone (AL-2671 lane A4, audit C1 #8)", () => {
  it("answers the command's typed profile_not_found refusal as its own not-found answer", async () => {
    m.updateError = {
      code: "P0002",
      hint: "profile_not_found",
      message: "Profile not found for this account",
    };
    const r = await patch({ firstName: "Ada" });
    expect(m.calls).toEqual([
      expect.objectContaining({
        p_tenant_id: T,
        p_profile_patch: expect.objectContaining({ first_name: "Ada" }),
      }),
    ]);
    expect(r).toEqual({
      status: 404,
      body: {
        error: "Your account profile was not found. Nothing was saved.",
        code: "profile_not_found",
        requestId: expect.any(String),
      },
    });
    expect(m.refresh).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it("keeps the donor-record answer for a not-found refusal without that hint", async () => {
    m.updateError = { code: "P0002", message: "Donor profile not found" };
    const r = await patch({ doNotEmail: true });
    expect(r).toEqual({
      status: 404,
      body: { error: "Donor profile not found", requestId: expect.any(String) },
    });
    expect(m.refresh).not.toHaveBeenCalled();
  });
});
