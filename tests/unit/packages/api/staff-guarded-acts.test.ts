import { callerFetch } from "./admin/organization-funds-fixture";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as refund } from "../../../../packages/api/src/admin/contribution-operations/route";
import { POST as invite } from "../../../../packages/api/src/admin/members/invitations";
import { POST as role } from "../../../../packages/api/src/admin/members/role";
import { POST as payment } from "../../../../packages/api/src/admin/payment-accounts/route";
import { GET as report } from "../../../../packages/api/src/admin/crm/reports/export";
import { createAdminDomainRouteHandlers } from "../../../../packages/api/src/domains/admin-routes";

import { POST as revokeMember } from "../../../../packages/api/src/admin/members/revoke";
import { POST as ownMemberCare } from "../../../../packages/api/src/admin/members/member-care";
import { POST as revokeInvitation } from "../../../../packages/api/src/admin/members/revoke-invitation";
import { POST_INVITE as inviteWorker } from "../../../../packages/api/src/admin/workers/commands";
import { PATCH as taxId } from "../../../../packages/api/src/admin/payment-accounts/tax-id";
import { PATCH as cardFee } from "../../../../packages/api/src/admin/payment-accounts/card-fee";
import { PATCH as missionaryStatement } from "../../../../packages/api/src/admin/payment-accounts/missionary-statement";
import { PATCH as taxTimeZone } from "../../../../packages/api/src/admin/payment-accounts/tax-time-zone";
import { POST as createSite } from "../../../../packages/api/src/admin/sites/settings";
import { POST as siteStatus } from "../../../../packages/api/src/admin/sites/status";
import { POST as siteBrand } from "../../../../packages/api/src/admin/sites/brand";
import {
  CHANGE as changeReceiving,
  SAVE_KEY as saveReceivingKey,
} from "../../../../packages/api/src/email/receiving/connection";

const h = {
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
};

const transport = vi.fn<typeof fetch>();

const domains = createAdminDomainRouteHandlers();

const cases = [
  ["refund", refund, { actionType: "refund", contributionId: h.user }],
  ["role", role, {}],
  ["invitation", invite, {}],
  ["revoke membership", revokeMember, {}],
  ["own Member Care access", ownMemberCare, {}],
  ["revoke invitation", revokeInvitation, {}],
  ["worker invitation", inviteWorker, {}],
  ["tax ID", taxId, {}],
  ["tax time zone", taxTimeZone, {}],
  ["card processing fee", cardFee, {}],
  ["words for donors to missionaries", missionaryStatement, {}],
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
  ["receiving key", saveReceivingKey, {}],
  ["receiving change", changeReceiving, {}],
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

  const dispatch = callerFetch(
    {
      userId: h.user,
      tenantId: h.tenant,
      assignmentId: h.user,
      profileId: h.user,
      email: null,
      revision: "1",
      role: "staff",
      staffRole: "finance",
      isTenantAdmin: true,
    },
    async (url, request) => {
      if (url.pathname !== "/rest/v1/rpc/check_staff_session" || url.search) {
        if (
          url.pathname.startsWith("/rest/v1/") &&
          !url.pathname.startsWith("/rest/v1/rpc/")
        ) {
          h.from(url.pathname);
        }

        h.fetch(request);
        throw new Error(`Unexpected side effect ${url}`);
      }

      const args: unknown = await request.json();

      const { data } = await h.rpc(
        url.pathname.slice("/rest/v1/rpc/".length),
        args,
      );

      return Response.json(data);
    },
    "fixture",
  );

  transport.mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    const read =
      url.pathname === "/auth/v1/user" || url.pathname === "/rest/v1/profiles";

    if (
      url.origin !== "http://127.0.0.1:54321" ||
      request.method !== (read ? "GET" : "POST")
    ) {
      throw new Error(`Unexpected ${request.method} ${url}`);
    }

    return await dispatch(request);
  });
  vi.stubGlobal("fetch", transport);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});

describe.each([false, true])("no fresh proof, path routing %s", (on) => {
  it.each(cases)(
    "refuses %s before any side effect",
    async (label, handler, body) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", on ? "1" : undefined);
      const host = on ? "give-hope-demo.localhost" : "admin.localhost";

      const defaultMethod = body ? "POST" : "GET";

      const request = new NextRequest(`http://${host}/api/admin/action`, {
        method:
          label === "tax ID" || label === "tax time zone"
            ? "PATCH"
            : defaultMethod,
        headers: {
          host,
          authorization: "Bearer fixture",
          "x-asym-role-class": "staff",
          "x-asym-name-tenant": h.tenant,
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
      expect(h.rpc).toHaveBeenCalledWith("check_staff_session", {
        p_tenant_id: h.tenant,
        p_touch: false,
      });
      expect(h.from).not.toHaveBeenCalled();
      expect(h.fetch).not.toHaveBeenCalled();
    },
  );
});
