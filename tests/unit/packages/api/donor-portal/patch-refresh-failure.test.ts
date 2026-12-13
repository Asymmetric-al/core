import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const m = vi.hoisted(() => ({
  ctx: {} as Row,
  writes: [] as { table: string; values: Row }[],
  updateError: null as null | { message: string },
  refresh: vi.fn(),
}));

function fakeSession() {
  return {
    rpc: async (fn: string, args: Row) => {
      if (fn !== "update_donor_portal_profile") {
        throw new Error(`Unexpected rpc ${fn}`);
      }

      const pPatch = (args.p_profile_patch ?? {}) as Row;
      const dPatch = (args.p_donor_patch ?? {}) as Row;

      if (Object.keys(pPatch).length > 0) {
        m.writes.push({ table: "profiles", values: pPatch });
      }

      if (Object.keys(dPatch).length > 0) {
        m.writes.push({ table: "donors", values: dPatch });
      }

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
import { ApiHttpError } from "../../../../../packages/api/src/shared/http-errors";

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
  m.writes = [];
  m.updateError = null;
  m.refresh.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("saving donor email preferences when the history refresh fails (AL-2681 WP8c-2 Piece 7b)", () => {
  it("answers a committed save as saved and reports the refresh failure apart", async () => {
    m.refresh.mockRejectedValue(
      new ApiHttpError(503, "Giving history changed while it was read."),
    );
    const r = await patch({ doNotEmail: true, receiptEmailFrequency: "never" });
    expect(m.writes).toEqual([
      {
        table: "donors",
        values: expect.objectContaining({
          do_not_email: true,
          receipt_email_frequency: "never",
        }),
      },
    ]);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      portal: null,
      saved: true,
      refreshError: expect.any(String),
    });
  });

  it("returns the refreshed portal with the save when the refresh succeeds", async () => {
    m.refresh.mockResolvedValue({ summary: { giftCount: 1 } });
    const r = await patch({ doNotEmail: false });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      portal: {
        summary: { giftCount: 1 },
        organizationWebsiteHost: "giving.example.test",
      },
      saved: true,
    });
  });

  it("still answers an error when the save itself fails, without a refresh", async () => {
    m.updateError = { message: "write refused" };
    const r = await patch({ doNotEmail: true });
    expect(r.status).toBe(500);
    expect(m.refresh).not.toHaveBeenCalled();
  });
});
