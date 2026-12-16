import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as refund } from "../../../../packages/api/src/admin/contribution-operations/route";
import { POST as invite } from "../../../../packages/api/src/admin/members/invitations";
import { POST as role } from "../../../../packages/api/src/admin/members/role";
import { POST as payment } from "../../../../packages/api/src/admin/payment-accounts/route";
import { GET as report } from "../../../../packages/api/src/admin/crm/reports/export";
import { createAdminDomainRouteHandlers } from "../../../../packages/api/src/domains/admin-routes";

import { POST as revokeMember } from "../../../../packages/api/src/admin/members/revoke";
import { POST as revokeInvitation } from "../../../../packages/api/src/admin/members/revoke-invitation";
import { POST_INVITE as inviteWorker } from "../../../../packages/api/src/admin/workers/commands";
import { PATCH as taxId } from "../../../../packages/api/src/admin/payment-accounts/tax-id";
import { POST as createSite } from "../../../../packages/api/src/admin/sites/settings";
import { POST as siteStatus } from "../../../../packages/api/src/admin/sites/status";
import { POST as siteBrand } from "../../../../packages/api/src/admin/sites/brand";

const h = vi.hoisted(() => ({
  user: "00000000-0000-0000-0000-000000000101",
  tenant: "00000000-0000-0000-0000-000000000001",
  rpc: vi.fn<
    (
      name: string,
      ...args: unknown[]
    ) => Promise<{ data: unknown; error: null }>
  >(),
  from: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("@asym/auth/context", async (original) => ({
  ...(await original<object>()),
  getAuthContext: async () => ({
    userId: h.user,
    tenantId: h.tenant,
    isAuthenticated: true,
    assignment: { assignmentId: h.user },
  }),
  requireAuth: vi.fn(),
  requireCapability: vi.fn(),
  requestScopeOf: () => ({ tenantId: h.tenant, assignmentId: h.user }),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: { from: h.from } }),
}));

vi.mock("../../../../packages/api/src/shared/request-session-client", () => ({
  requestCarriesSupabaseSession: () => true,
  createRequestSessionClient: async () => ({ rpc: h.rpc, from: h.from }),
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: () => ({ log: vi.fn() }),
}));

const domains = createAdminDomainRouteHandlers();

const cases = [
  ["refund", refund, { actionType: "refund", contributionId: h.user }],
  ["role", role, {}],
  ["invitation", invite, {}],
  ["revoke membership", revokeMember, {}],
  ["revoke invitation", revokeInvitation, {}],
  ["worker invitation", inviteWorker, {}],
  ["tax ID", taxId, {}],
  ["create site", createSite, {}],
  ["site status", siteStatus, {}],
  ["site brand", siteBrand, {}],
  ["payment account", payment, {}],
  ["export", report, null],
  ["cancel", domains.cancelPOST, { attemptId: h.user }],
  ["add", domains.addPOST, {}],
  ["check", domains.checkPOST, {}],
  ["designate home", domains.homePOST, {}],
  ["activate", domains.activatePOST, {}],
] as const;

beforeEach(() => {
  h.rpc.mockReset().mockResolvedValue({
    data: {
      state: "active",
      user_id: h.user,
      session_id: h.user,
      proof: null,
    },
    error: null,
  });
  vi.stubGlobal("fetch", h.fetch);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe.each([false, true])("no fresh proof, path routing %s", (on) => {
  it.each(cases)(
    "refuses %s before any side effect",
    async (label, handler, body) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", on ? "1" : undefined);
      const host = on ? "give-hope-demo.localhost" : "admin.localhost";

      const defaultMethod = body ? "POST" : "GET";

      const request = new NextRequest(`http://${host}/api/admin/action`, {
        method: label === "tax ID" ? "PATCH" : defaultMethod,
        headers: {
          host,
          "content-type": "application/json",
          origin: `http://${host}`,
        },
        ...(body && { body: JSON.stringify(body) }),
      });

      const answer = await handler(request);
      expect(answer.status).toBe(403);
      await expect(answer.json()).resolves.toMatchObject({
        code: "FRESH_PROOF_REQUIRED",
      });
      expect(answer.headers.get("x-asym-fresh-proof")).toBe("required");
      expect(answer.headers.get("cache-control")).toContain("no-store");
      expect(h.rpc.mock.calls.map((call) => call[0])).toEqual([
        "check_staff_session",
      ]);
      expect(h.from).not.toHaveBeenCalled();
      expect(h.fetch).not.toHaveBeenCalled();
    },
  );
});
