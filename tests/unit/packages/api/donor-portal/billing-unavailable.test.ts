import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET as paymentMethodsGET,
  POST as billingPortalPOST,
} from "../../../../../packages/api/src/donor-portal/billing";

const state = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  getAdminClient: vi.fn(),
  session: vi.fn(),
  provider: vi.fn(),
}));

vi.mock("../../../../../packages/api/src/stripe/client", () => ({
  createStripeClient: state.provider,
}));

vi.mock(import("@asym/auth/context"), async (importOriginal) => ({
  ...(await importOriginal()),
  getAuthContext: state.getAuthContext,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: state.getAdminClient,
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: state.session,
}));

const TENANT = "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a";
const PROFILE = "00000000-0000-4000-8000-0000000000aa";

function donorAuthContext() {
  return {
    isAuthenticated: true,
    userId: "user-donor",
    email: null,
    tenantId: TENANT,
    role: "donor" as const,
    profileId: PROFILE,
    memberships: [
      {
        tenantId: TENANT,
        role: "donor" as const,
        staffRole: null,
        isActive: true,
        isTenantAdmin: false,
      },
    ],
    assignment: {
      assignmentId: "00000000-0000-4000-8000-0000000000b1",
      userId: "user-donor",
      tenantId: TENANT,
      revision: "r1",
      membershipRole: "donor" as const,
      staffRole: null,
      isTenantAdmin: false,
    },
    assignmentDenial: null,
  };
}

function seed(key: string | null, owner = "user-donor") {
  const tables = {
    tenants: [{ id: TENANT, stripe_secret_key: key }],
    account_links: [
      { tenant_id: TENANT, user_id: owner, party_id: "party" },
      { tenant_id: "other", user_id: "user-donor", party_id: "foreign" },
    ],
    donors: [
      {
        id: "donor",
        tenant_id: TENANT,
        party_id: "party",
        stripe_customer_id: "cus_existing",
      },
      { id: "other", tenant_id: "other", party_id: "foreign" },
    ],
  };

  const client =
    strictTableClient<(typeof tables)[keyof typeof tables][number]>(tables);

  state.session.mockReturnValue(client);

  return client;
}

beforeEach(() => {
  vi.clearAllMocks();
  state.getAuthContext.mockResolvedValue(donorAuthContext());
  state.getAdminClient.mockReturnValue({
    client: null,
    error: "Unexpected privileged read",
  });
});

describe.each(["GET", "POST"] as const)("donor billing %s", (method) => {
  function call() {
    const handler = method === "GET" ? paymentMethodsGET : billingPortalPOST;

    return handler(
      new NextRequest("https://donor.example.test/api/donor/billing", {
        method,
        headers: { authorization: "Bearer fixture" },
      }),
    );
  }

  it.each([null, "sk_test_fixture"])(
    "serves the owning donor without using the configured key (%s)",
    async (key) => {
      const client = seed(key);
      const response = await call();
      expect(response.status).toBe(method === "GET" ? 200 : 503);
      await expect(response.json()).resolves.toMatchObject(
        method === "GET"
          ? { status: "not_linked", methods: [] }
          : { code: "billing_unavailable" },
      );
      expect(client.calls).toEqual(["from:account_links", "from:donors"]);
      expect(state.session).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.objectContaining({
          global: {
            headers: {
              Authorization: "Bearer fixture",
              "x-asym-tenant": TENANT,
              "x-asym-assignment": "00000000-0000-4000-8000-0000000000b1",
            },
          },
        }),
      );
      expect(state.getAdminClient).not.toHaveBeenCalled();
      expect(state.provider).not.toHaveBeenCalled();
    },
  );

  it("refuses another login's donor and a link in another tenant", async () => {
    seed(null, "someone-else");
    expect((await call()).status).toBe(404);
    expect(state.provider).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller before looking up a donor", async () => {
    state.getAuthContext.mockResolvedValue({ isAuthenticated: false });
    expect((await call()).status).toBe(401);
    expect(state.session).not.toHaveBeenCalled();
    expect(state.provider).not.toHaveBeenCalled();
  });
});
