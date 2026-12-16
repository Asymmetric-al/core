import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as AuthModule from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import type { AuthMembership } from "@asym/auth/permissions";
import { POST as closeFund } from "../../../../../packages/api/src/admin/funds/close";
import { PATCH as updateFund } from "../../../../../packages/api/src/admin/funds/fund";
import {
  GET as listFunds,
  POST as createFund,
} from "../../../../../packages/api/src/admin/funds/index";
import {
  POST as pinFund,
  PUT as setShortcuts,
} from "../../../../../packages/api/src/admin/funds/shortcuts";
import { POST as setVisibility } from "../../../../../packages/api/src/admin/funds/visibility";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  createRequestSessionClient: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: mocks.getAuthContext,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: vi.fn(() => ({ client: {}, error: null })),
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: vi.fn(() => ({})),
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../../packages/api/src/shared/request-session-client")
    >()),
    createRequestSessionClient: mocks.createRequestSessionClient,
  }),
);

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const ENTITY_OTHER = "22222222-2222-4222-8222-222222222222";
const CROSS_ORG_FUND = "33333333-3333-4333-8333-333333333333";

function makeAuthContext(membership: Partial<AuthMembership>): AuthContext {
  const full = {
    tenantId: TENANT_A,
    role: "staff",
    staffRole: "finance",
    isActive: true,
    isTenantAdmin: false,
    ...membership,
  } satisfies AuthMembership;

  return {
    userId: "00000000-0000-4000-8000-0000000000b1",
    email: "staff@example.test",
    tenantId: TENANT_A,
    role: full.isTenantAdmin ? "admin" : full.role,
    assignment: {
      assignmentId: "00000000-0000-4000-8000-000000000001",
      tenantId: TENANT_A,
      userId: "00000000-0000-4000-8000-0000000000b1",
      membershipRole: full.role,
      staffRole: full.staffRole,
      isTenantAdmin: full.isTenantAdmin,
      revision: "1",
    },
    memberships: [full],
    profileId: "00000000-0000-4000-8000-0000000000c1",
    isAuthenticated: true,
  };
}

function makeRequest(method: string, path: string, body?: unknown) {
  const headers = new Headers({
    cookie: "__Host-sb-127-auth-token=test-session",
  });

  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }

  return new NextRequest(`https://admin.example.test${path}`, {
    method,
    headers,
    body: JSON.stringify(body),
  });
}

describe("AL-2681 WP8d PR 1 (R8e): real withOperation authorization (403) and cross-org P0002 (404) through all seven fund handlers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refuses staff:finance (non-tenant-admin) with 403 across all seven handlers before any sessionClient call", async () => {
    const rpc = vi.fn();
    const from = vi.fn();
    mocks.getAuthContext.mockResolvedValue(
      makeAuthContext({ staffRole: "finance", isTenantAdmin: false }),
    );
    mocks.createRequestSessionClient.mockResolvedValue({ rpc, from });

    const routeCtx = {
      params: Promise.resolve({ fundId: CROSS_ORG_FUND }),
    };

    const responses = await Promise.all([
      listFunds(makeRequest("GET", "/api/admin/organization-funds")),
      createFund(
        makeRequest("POST", "/api/admin/organization-funds", {
          legalEntityId: ENTITY_OTHER,
          name: "Finance Attempt",
        }),
      ),
      updateFund(
        makeRequest(
          "PATCH",
          `/api/admin/organization-funds/${CROSS_ORG_FUND}`,
          {
            name: "Finance Edit",
          },
        ),
        routeCtx,
      ),
      setVisibility(
        makeRequest(
          "POST",
          `/api/admin/organization-funds/${CROSS_ORG_FUND}/visibility`,
          { publicVisibility: "listed", reason: null },
        ),
        routeCtx,
      ),
      setShortcuts(
        makeRequest("PUT", "/api/admin/organization-funds/shortcuts", {
          fundIds: [CROSS_ORG_FUND],
        }),
      ),
      pinFund(
        makeRequest("POST", "/api/admin/organization-funds/shortcuts", {
          fundId: CROSS_ORG_FUND,
        }),
      ),
      closeFund(
        makeRequest(
          "POST",
          `/api/admin/organization-funds/${CROSS_ORG_FUND}/close`,
          { reason: "Finance close attempt" },
        ),
        routeCtx,
      ),
    ]);

    for (const res of responses) {
      expect(res.status).toBe(403);
    }

    expect(rpc).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });

  it("returns 404 no-store when a tenant_admin targets a cross-org fund or legal entity (P0002)", async () => {
    const rpc = vi.fn(async (fn: string) => ({
      data: null,
      error: {
        code: "P0002",
        message:
          fn === "create_organization_fund"
            ? "legal_entity_not_found"
            : "fund_not_found",
      },
    }));

    mocks.getAuthContext.mockResolvedValue(
      makeAuthContext({ staffRole: "finance", isTenantAdmin: true }),
    );
    mocks.createRequestSessionClient.mockResolvedValue({ rpc, from: vi.fn() });

    const routeCtx = {
      params: Promise.resolve({ fundId: CROSS_ORG_FUND }),
    };

    const calls: [string, Promise<Response>][] = [
      [
        "POST create (cross-org entity)",
        createFund(
          makeRequest("POST", "/api/admin/organization-funds", {
            legalEntityId: ENTITY_OTHER,
            name: "Cross Org Entity Fund",
          }),
        ),
      ],
      [
        "PATCH update",
        updateFund(
          makeRequest(
            "PATCH",
            `/api/admin/organization-funds/${CROSS_ORG_FUND}`,
            { name: "Cross Org Edit" },
          ),
          routeCtx,
        ),
      ],
      [
        "POST visibility",
        setVisibility(
          makeRequest(
            "POST",
            `/api/admin/organization-funds/${CROSS_ORG_FUND}/visibility`,
            { publicVisibility: "listed", reason: null },
          ),
          routeCtx,
        ),
      ],
      [
        "PUT shortcuts",
        setShortcuts(
          makeRequest("PUT", "/api/admin/organization-funds/shortcuts", {
            fundIds: [CROSS_ORG_FUND],
          }),
        ),
      ],
      [
        "POST pin",
        pinFund(
          makeRequest("POST", "/api/admin/organization-funds/shortcuts", {
            fundId: CROSS_ORG_FUND,
          }),
        ),
      ],
      [
        "POST close",
        closeFund(
          makeRequest(
            "POST",
            `/api/admin/organization-funds/${CROSS_ORG_FUND}/close`,
            { reason: "Cross org close attempt" },
          ),
          routeCtx,
        ),
      ],
    ];

    for (const [label, promise] of calls) {
      const res = await promise;
      expect(res.status, label).toBe(404);
      expect(res.headers.get("cache-control"), label).toBe("no-store");
    }

    expect(rpc).toHaveBeenCalledTimes(calls.length);
  });
});
