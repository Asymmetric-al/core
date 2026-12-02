import { serverEnv } from "@asym/env";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  donor: { id: "donor-1", stripe_customer_id: null as string | null },
  tenantRow: { id: "tenant-1" } as Record<string, unknown> | null,
  tenantError: null as { message: string } | null,
  listDonorWallet: vi.fn(),
}));

vi.mock("../../../../../packages/api/src/shared/with-operation", () => ({
  withPlatformOperation: (handler: unknown) => handler,
}));

vi.mock("../../../../../packages/api/src/donor-portal/service", () => ({
  resolveDonorPortalContext: async () => ({ donor: state.donor }),
}));

vi.mock("../../../../../packages/api/src/donor-portal/wallet", () => ({
  listDonorWallet: state.listDonorWallet,
}));

const { GET, POST } =
  await import("../../../../../packages/api/src/donor-portal/billing");

const UNAVAILABLE = {
  code: "billing_unavailable",
  error:
    "Saved payment methods and billing settings aren't available here yet.",
};

const supabaseAdmin = {
  from: (table: string) => {
    if (table !== "tenants") throw new Error(`unexpected table ${table}`);
    return {
      select: () => ({
        eq: () => ({
          maybeSingle: async () =>
            state.tenantError
              ? { data: null, error: state.tenantError }
              : { data: state.tenantRow, error: null },
        }),
      }),
    };
  },
};

type Handler = (context: unknown) => Promise<Response>;

function call(handler: unknown, method: "GET" | "POST") {
  return (handler as Handler)({
    supabaseAdmin,
    auth: { profileId: "profile-1", tenantId: "tenant-1" },
    request: new Request(
      `https://donor.example.test/api/donor/${method === "GET" ? "payment-methods" : "billing-portal"}`,
      { method },
    ),
  });
}

const envRecord = serverEnv as unknown as Record<string, unknown>;
let previousKey: unknown;

beforeEach(() => {
  previousKey = envRecord.STRIPE_SECRET_KEY;
  envRecord.STRIPE_SECRET_KEY = "sk_test_platform";
  state.donor = { id: "donor-1", stripe_customer_id: null };
  state.tenantRow = { id: "tenant-1" };
  state.tenantError = null;
  state.listDonorWallet.mockReset();
});

afterEach(() => {
  envRecord.STRIPE_SECRET_KEY = previousKey;
});

describe("AL-2681 part C-3, ruling 4: the donor's billing answers billing_unavailable when the organization stores no Stripe key", () => {
  it.each(["GET", "POST"] as const)(
    "%s: a donor with no Stripe customer gets 503 billing_unavailable, before the customer-link check, though the platform key is set",
    async (method) => {
      const response = await call(method === "GET" ? GET : POST, method);

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual(UNAVAILABLE);
    },
  );

  it.each(["GET", "POST"] as const)(
    "%s: a donor with a Stripe customer gets the same answer, and the wallet is never read",
    async (method) => {
      state.donor = { id: "donor-1", stripe_customer_id: "cus_1" };

      const response = await call(method === "GET" ? GET : POST, method);

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual(UNAVAILABLE);
      expect(state.listDonorWallet).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["GET", null],
    ["POST", null],
    ["GET", "cus_1"],
    ["POST", "cus_1"],
  ] as const)(
    "AL-2681 part C-3 fix round B2 & #2857 item 77: %s with customer %s, when the organization's row cannot be read, throws a 500 ApiHttpError without carrying the lookup error message",
    async (method, customer) => {
      state.donor = { id: "donor-1", stripe_customer_id: customer };
      state.tenantError = { message: "tenants unavailable" };

      const caught = await call(method === "GET" ? GET : POST, method).catch(
        (error: unknown) => error,
      );
      expect(caught).toMatchObject({
        name: "ApiHttpError",
        status: 500,
      });
      expect(caught instanceof Error ? caught.message : "").not.toContain(
        "tenants unavailable",
      );
    },
  );

  it("an organization that does not exist is 404", async () => {
    state.tenantRow = null;

    const response = await call(GET, "GET");
    expect(response.status).toBe(404);
  });

  it("an organization that stores its own key keeps today's answers: not_linked for the wallet, 409 for the portal", async () => {
    state.tenantRow = { id: "tenant-1", stripe_secret_key: "sk_test_tenant" };

    const wallet = await call(GET, "GET");
    expect(wallet.status).toBe(200);
    expect(await wallet.json()).toEqual({ status: "not_linked", methods: [] });

    const portal = await call(POST, "POST");
    expect(portal.status).toBe(409);
  });
});
