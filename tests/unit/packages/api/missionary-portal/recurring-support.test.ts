import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { recurringSupportGET } from "../../../../../packages/api/src/missionary-portal";

import type * as AuthModule from "../../../../../packages/auth/context";
import type { AuthContext } from "../../../../../packages/auth/context";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const DONOR = "00000000-0000-4000-8000-0000000000d1";

const h = vi.hoisted(() => ({
  auth: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: h.auth,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => {
    throw new Error("monthly support used the service key");
  },
}));

vi.mock("@asym/lib/audit/logger", () => ({ createAuditLogger: () => ({}) }));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (original) => ({
    ...(await original<object>()),
    createRequestSessionClient: async () => ({ rpc: h.rpc }),
    requestCarriesSupabaseSession: () => true,
  }),
);

function caller(role: "missionary" | "staff"): AuthContext {
  return {
    userId: "00000000-0000-4000-9000-000000000001",
    email: "worker@example.org",
    tenantId: TENANT,
    role,
    profileId: "00000000-0000-4000-9000-000000000001",
    isAuthenticated: true,
    assignmentDenial: null,
    memberships: [
      {
        tenantId: TENANT,
        role,
        staffRole: role === "staff" ? "finance" : null,
        isActive: true,
        isTenantAdmin: false,
      },
    ],
    assignment: {
      assignmentId: "00000000-0000-4000-9000-0000000000a1",
      userId: "00000000-0000-4000-9000-000000000001",
      tenantId: TENANT,
      revision: "1",
      membershipRole: role,
      staffRole: role === "staff" ? "finance" : null,
      isTenantAdmin: false,
    },
  } as AuthContext;
}

const LINES = [
  {
    donor_id: DONOR,
    amount_cents: 2500,
    currency: "usd",
    status: "past_due",
    next_date: "2027-03-31",
    invoice_status: "payment_failed",
  },
  {
    donor_id: null,
    amount_cents: 1000,
    currency: "usd",
    status: "active",
    next_date: "2027-03-15",
    invoice_status: "paid",
  },
];

function get(query = "") {
  return new NextRequest(`http://localhost/api/missionary/recurring${query}`, {
    headers: { authorization: "Bearer caller-token" },
  });
}

beforeEach(() => {
  h.auth.mockReset();
  h.rpc.mockReset();
});

describe("a missionary's monthly support", () => {
  it("reads every support line on the caller's session, masked lines included", async () => {
    h.auth.mockResolvedValue(caller("missionary"));
    h.rpc.mockResolvedValue({ data: LINES, error: null });

    const response = await recurringSupportGET(get());

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ support: LINES });
    expect(h.rpc).toHaveBeenCalledWith("missionary_recurring_support", {
      p_tenant: TENANT,
      p_donor_ids: null,
      p_limit: 100,
    });
  });

  it("reads one partner's support when the page names the partner", async () => {
    h.auth.mockResolvedValue(caller("missionary"));
    h.rpc.mockResolvedValue({ data: [LINES[0]], error: null });

    const response = await recurringSupportGET(get(`?donorId=${DONOR}`));

    expect(response.status).toBe(200);
    expect(h.rpc).toHaveBeenCalledWith("missionary_recurring_support", {
      p_tenant: TENANT,
      p_donor_ids: [DONOR],
      p_limit: 100,
    });
  });

  it("refuses a malformed partner id before any read", async () => {
    h.auth.mockResolvedValue(caller("missionary"));

    const response = await recurringSupportGET(get("?donorId=nope"));

    expect(response.status).toBe(400);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("refuses staff, who read monthly gifts in Mission Control", async () => {
    h.auth.mockResolvedValue(caller("staff"));

    const response = await recurringSupportGET(get());

    expect(response.status).toBe(403);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("tells a worker with no worker record why the read is refused", async () => {
    h.auth.mockResolvedValue(caller("missionary"));
    h.rpc.mockResolvedValue({
      data: null,
      error: {
        code: "42501",
        message: "tenant_guard: the caller has no ministry in this tenant",
        hint: "worker_record_not_set_up",
      },
    });

    const response = await recurringSupportGET(get());

    expect(response.status).toBe(409);
  });
});
