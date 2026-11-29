import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NextRequest } from "next/server";

const getAdminClientMock = vi.fn();
const getAuthContextMock = vi.fn();
const requireRoleMock = vi.fn();
const createAuditLoggerMock = vi.fn();
const revalidateAdminContributionsCacheMock = vi.fn();

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: getAdminClientMock,
}));

vi.mock("@asym/auth/context", () => ({
  getAuthContext: getAuthContextMock,
  requireRole: requireRoleMock,
  // AL-2675: the gates that replaced requireRole, stubbed alike.
  requireCapability: requireRoleMock,
  requireTenantAdministrator: requireRoleMock,
  requireRoleClass: requireRoleMock,
  requireAuth: () => undefined,
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: createAuditLoggerMock,
}));

vi.mock("zod", () => {
  const stringSchema = {
    min: () => stringSchema,
    optional: () => stringSchema,
    uuid: () => stringSchema,
  };
  const objectSchema = {
    parse: (value: unknown) => value,
    refine: () => objectSchema,
  };

  return {
    z: {
      object: () => objectSchema,
      string: () => stringSchema,
    },
  };
});

vi.mock("@asym/env", () => ({
  serverEnv: {},
}));

vi.mock("../../../../../../packages/api/src/shared/cache-tags", () => ({
  revalidateAdminContributionsCache: revalidateAdminContributionsCacheMock,
}));

vi.mock("../../../../../../packages/api/src/stripe/client", () => ({
  createStripeClient: vi.fn(() => ({})),
}));

function createJsonRequest(body: unknown): NextRequest {
  return new Request(
    "https://admin.example.test/api/admin/contributions/replay",
    {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method: "POST",
    },
  ) as NextRequest;
}

async function loadPostRoute() {
  const route =
    await import("../../../../../../packages/api/src/admin/contributions/replay");
  return route.POST;
}

describe("admin contributions replay route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAdminClientMock.mockReturnValue({
      client: { from: vi.fn() },
      error: null,
    });
    getAuthContextMock.mockResolvedValue({
      email: "admin@example.test",
      memberships: [],
      profileId: "profile_1",
      role: "admin",
      tenantId: "tenant_1",
      userId: "user_1",
    });
    createAuditLoggerMock.mockReturnValue({});
  });

  it("AL-2681 part C-2b: a stored Stripe event is no longer replayed here: 410 in the retirement words, with nothing read or written", async () => {
    const from = vi.fn();
    const rpc = vi.fn();
    getAdminClientMock.mockReturnValue({ client: { from, rpc }, error: null });
    const POST = await loadPostRoute();

    const response = await POST(createJsonRequest({ stripeEventId: "evt_1" }));
    const payload = (await response.json()) as { error?: string };

    expect({ status: response.status, error: payload.error }).toEqual({
      status: 410,
      error:
        "Stored Stripe events can no longer be replayed here, because the old payment webhook that processed them was retired. Record any change with a contribution correction.",
    });
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(revalidateAdminContributionsCacheMock).not.toHaveBeenCalled();
  });

  it("AL-2681 part C-2a: a donation saga outbox row is no replay target: refused naming the targets there are, with nothing processed", async () => {
    const POST = await loadPostRoute();

    const response = await POST(
      createJsonRequest({
        donationSagaOutboxId: "22222222-2222-4222-8222-222222222222",
      }),
    );
    const payload = (await response.json()) as { error?: string };

    expect({ status: response.status, error: payload.error }).toEqual({
      status: 400,
      error:
        "Provide exactly one replay target: stagedGiftId or receiptSendId.",
    });
    expect(revalidateAdminContributionsCacheMock).not.toHaveBeenCalled();
  });

  it("returns 410 when replaying a retired staged-gift CRM posting", async () => {
    const POST = await loadPostRoute();

    const response = await POST(
      createJsonRequest({
        stagedGiftId: "11111111-1111-4111-8111-111111111111",
      }),
    );
    const payload = (await response.json()) as { error?: string };

    expect({
      status: response.status,
      error: payload.error,
    }).toEqual({
      status: 410,
      error: expect.stringMatching(/Twenty CRM posting is retired/i),
    });
    expect(revalidateAdminContributionsCacheMock).not.toHaveBeenCalled();
  });
});
