import { beforeEach, describe, expect, it, vi } from "vitest";

const { getAdminClientMock, getAuthContextMock, requireRoleMock } = vi.hoisted(
  () => ({
    getAdminClientMock: vi.fn(),
    getAuthContextMock: vi.fn(),
    requireRoleMock: vi.fn(),
  }),
);

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: getAdminClientMock,
}));

vi.mock("@asym/auth/context", () => ({
  getAuthContext: getAuthContextMock,
  requireAuth: vi.fn(),
  requireRole: requireRoleMock,
  // AL-2675: the gates that replaced requireRole, stubbed alike.
  requireCapability: requireRoleMock,
  requireTenantAdministrator: requireRoleMock,
  requireRoleClass: requireRoleMock,
}));

import {
  GET as getDonorPortal,
  PATCH as patchDonorPortal,
} from "../../../../../packages/api/src/donor-portal";
import {
  getOwnedDonation,
  getOwnedStatementDonations,
} from "../../../../../packages/api/src/donor-portal/service";
import { GET as downloadGivingActivity } from "../../../../../packages/api/src/donor-portal/statements";

type QueryResult<T> = {
  data: T | null;
  error: { code?: string; message: string } | null;
};

function createQueryMock<T>(result: QueryResult<T>) {
  const query: {
    select: ReturnType<typeof vi.fn>;
    eq: ReturnType<typeof vi.fn>;
    gte: ReturnType<typeof vi.fn>;
    lt: ReturnType<typeof vi.fn>;
    order: ReturnType<typeof vi.fn>;
    range: ReturnType<typeof vi.fn>;
    limit: ReturnType<typeof vi.fn>;
    single: ReturnType<typeof vi.fn>;
    maybeSingle: ReturnType<typeof vi.fn>;
    then?: PromiseLike<QueryResult<T>>["then"];
  } = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    gte: vi.fn(() => query),
    lt: vi.fn(() => query),
    order: vi.fn(() => query),
    range: vi.fn((from: number, to: number) =>
      Promise.resolve({
        ...result,
        data: Array.isArray(result.data)
          ? result.data.slice(from, to + 1)
          : result.data,
      }),
    ),
    limit: vi.fn(() => query),
    single: vi.fn(() => Promise.resolve(result)),
    maybeSingle: vi.fn(() => Promise.resolve(result)),
  };

  query.then = (onFulfilled, onRejected) =>
    Promise.resolve(result).then(onFulfilled, onRejected);

  return query;
}

function createUpdateMock<T>(result: QueryResult<T>) {
  const query: {
    update: ReturnType<typeof vi.fn>;
    eq: ReturnType<typeof vi.fn>;
    then?: PromiseLike<QueryResult<T>>["then"];
  } = {
    update: vi.fn(() => query),
    eq: vi.fn(() => query),
  };

  query.then = (onFulfilled, onRejected) =>
    Promise.resolve(result).then(onFulfilled, onRejected);

  return query;
}

function request(path = "/api/donor/portal") {
  return new Request(`https://donor.example.test${path}`) as never;
}

describe("donor portal auth and ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireRoleMock.mockImplementation(() => undefined);
    getAdminClientMock.mockReturnValue({
      client: { from: vi.fn() },
      error: null,
    });
    getAuthContextMock.mockResolvedValue({
      isAuthenticated: true,
      userId: "user-1",
      tenantId: "tenant-1",
      role: "donor",
      memberships: [],
      profileId: "profile-1",
      email: "donor@example.com",
    });
  });

  it("requires the donor role for the donor portal route", async () => {
    requireRoleMock.mockImplementation(() => {
      throw new Error("Forbidden: requires donor role");
    });

    const response = await getDonorPortal(request());

    expect(response.status).toBe(403);
    expect(requireRoleMock).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: "profile-1" }),
      ["donor"],
    );
  });

  it("returns the deterministic E2E donor portal snapshot when admin Supabase is unavailable", async () => {
    const originalBypass = process.env.E2E_AUTH_BYPASS;
    process.env.E2E_AUTH_BYPASS = "true";
    getAdminClientMock.mockReturnValue({
      client: null,
      error:
        "Admin endpoints are disabled because SUPABASE_SERVICE_ROLE_KEY is not configured.",
    });
    getAuthContextMock.mockResolvedValue({
      isAuthenticated: true,
      userId: "e2e-donor-user",
      tenantId: "00000000-0000-0000-0000-000000000001",
      role: "donor",
      memberships: [],
      profileId: "11111111-1111-1111-1111-111111111111",
      email: null,
    });
    requireRoleMock.mockImplementation(() => undefined);

    try {
      const response = await getDonorPortal(request());
      const payload = (await response.json()) as {
        portal?: {
          profile?: { id: string; displayName: string };
          donations?: unknown[];
          recurringGifts?: unknown[];
        };
      };

      expect(response.status).toBe(200);
      expect(payload.portal?.profile).toMatchObject({
        id: "11111111-1111-1111-1111-111111111111",
        displayName: "Jordan Hale",
      });
      expect(payload.portal?.donations?.length).toBeGreaterThan(0);
      expect(payload.portal?.recurringGifts?.length).toBeGreaterThan(0);
    } finally {
      process.env.E2E_AUTH_BYPASS = originalBypass;
    }
  });

  it("returns a generic donor profile update error without exposing backend details (D-18, AL-2678 WP5 rest: the donor is read through the caller's account link and its Party, as a list of at most two)", async () => {
    const profileLookup = createQueryMock({
      data: { id: "profile-1", tenant_id: "tenant-1" },
      error: null,
    });
    const linkLookup = createQueryMock({
      data: { party_id: "party-1" },
      error: null,
    });
    const donorLookup = createQueryMock({
      data: [{ id: "donor-1", tenant_id: "tenant-1", profile_id: "profile-1" }],
      error: null,
    });
    const profileUpdate = createUpdateMock({
      data: null,
      error: { message: "duplicate key value violates private constraint" },
    });
    const profileQueries = [profileLookup, profileUpdate];
    const donorQueries = [donorLookup];
    const supabase = {
      from: vi.fn((table: string) => {
        if (table === "profiles") return profileQueries.shift();
        if (table === "account_links") return linkLookup;
        if (table === "donors") return donorQueries.shift();
        throw new Error(`Unexpected table ${table}`);
      }),
    };
    getAdminClientMock.mockReturnValue({
      client: supabase,
      error: null,
    });

    const response = await patchDonorPortal(
      new Request("https://donor.example.test/api/donor/portal", {
        body: JSON.stringify({ firstName: "Ada" }),
        headers: { "Content-Type": "application/json" },
        method: "PATCH",
      }) as never,
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: "Unable to update donor profile.",
      requestId: expect.any(String),
    });
  });

  it("scopes donor receipt lookup by donation id, tenant, and donor", async () => {
    const query = createQueryMock({
      data: {
        id: "donation-1",
        amount: 1000,
        currency: "usd",
        status: "completed",
        donation_type: "one_time",
        payment_method: "Stripe",
        is_recurring: false,
        recurring_interval: null,
        gift_date: "2026-05-01T00:00:00.000Z",
        created_at: "2026-05-01T00:00:00.000Z",
        completed_at: null,
        processed_at: null,
        stripe_payment_intent_id: "pi_1",
        stripe_charge_id: "ch_1",
        fund: null,
        missionary: null,
      },
      error: null,
    });
    const supabase = { from: vi.fn(() => query) };

    await getOwnedDonation({
      supabaseAdmin: supabase as never,
      donationId: "donation-1",
      donorId: "donor-1",
      tenantId: "tenant-1",
    });

    expect(supabase.from).toHaveBeenCalledWith("donations");
    expect(query.eq).toHaveBeenCalledWith("id", "donation-1");
    expect(query.eq).toHaveBeenCalledWith("tenant_id", "tenant-1");
    expect(query.eq).toHaveBeenCalledWith("donor_id", "donor-1");
  });

  it("returns a 404-style error when a donor receipt is not owned by the donor", async () => {
    const query = createQueryMock({
      data: null,
      error: { code: "PGRST116", message: "No rows found" },
    });

    await expect(
      getOwnedDonation({
        supabaseAdmin: { from: vi.fn(() => query) } as never,
        donationId: "donation-2",
        donorId: "donor-1",
        tenantId: "tenant-1",
      }),
    ).rejects.toMatchObject({
      status: 404,
      message: "Donation not found",
    });
  });

  it("scopes annual statements by tenant, donor, and requested year", async () => {
    const query = createQueryMock({
      data: [
        {
          id: "settled",
          amount: 1000,
          currency: "usd",
          status: "completed",
          donation_type: "one_time",
          payment_method: "Stripe",
          is_recurring: false,
          recurring_interval: null,
          gift_date: "2026-02-01T00:00:00.000Z",
          created_at: "2026-02-01T00:00:00.000Z",
          completed_at: null,
          processed_at: null,
          stripe_payment_intent_id: "pi_1",
          stripe_charge_id: "ch_1",
          fund: null,
          missionary: null,
        },
        {
          id: "pending",
          amount: 2000,
          currency: "usd",
          status: "pending",
          donation_type: "one_time",
          payment_method: "Stripe",
          is_recurring: false,
          recurring_interval: null,
          gift_date: "2026-03-01T00:00:00.000Z",
          created_at: "2026-03-01T00:00:00.000Z",
          completed_at: null,
          processed_at: null,
          stripe_payment_intent_id: "pi_2",
          stripe_charge_id: null,
          fund: null,
          missionary: null,
        },
      ],
      error: null,
    });
    const supabase = { from: vi.fn(() => query) };

    const donations = await getOwnedStatementDonations({
      supabaseAdmin: supabase as never,
      donorId: "donor-1",
      tenantId: "tenant-1",
      year: 2026,
    });

    expect(query.eq).toHaveBeenCalledWith("tenant_id", "tenant-1");
    expect(query.eq).toHaveBeenCalledWith("donor_id", "donor-1");
    expect(query.gte).toHaveBeenCalledWith(
      "gift_date",
      "2026-01-01T00:00:00.000Z",
    );
    expect(query.lt).toHaveBeenCalledWith(
      "gift_date",
      "2027-01-01T00:00:00.000Z",
    );
    expect(donations).toHaveLength(1);
    expect(donations[0]?.id).toBe("settled");
  });

  it("keeps scoped same-day gifts after the PostgREST response limit", async () => {
    const rows = Array.from({ length: 1001 }, (_, index) => ({
      id: `gift-${String(index).padStart(4, "0")}`,
      gift_date: "2026-02-01",
      amount: 100,
      currency: "usd",
      status: index === 0 ? "pending" : "completed",
      missionary: null,
      fund: null,
    }));
    const query = createQueryMock({ data: rows.slice(0, 1000), error: null });
    query.range.mockImplementation((from: number, to: number) =>
      Promise.resolve({ data: rows.slice(from, to + 1), error: null }),
    );
    const donations = await getOwnedStatementDonations({
      supabaseAdmin: { from: () => query } as never,
      donorId: "donor-1",
      tenantId: "tenant-1",
      year: 2026,
    });

    expect(donations.map(({ id }) => id)).toEqual(
      rows.slice(1).map(({ id }) => id),
    );
    expect(query.order).toHaveBeenCalledWith("gift_date", { ascending: true });
    expect(query.order).toHaveBeenCalledWith("id", { ascending: true });
    for (const field of ["tenant_id", "donor_id", "intake_format"]) {
      expect(query.eq.mock.calls.filter(([key]) => key === field)).toHaveLength(
        query.range.mock.calls.length,
      );
    }
  });

  it("exports owned gift activity with gross amounts and refunds separated by currency", async () => {
    const date = "2026-02-01T00:00:00.000Z";
    const settled = {
      status: "completed",
      gift_date: date,
      fund: { id: "water", name: "Water" },
    };
    const activity = createQueryMock({
      data: [
        {
          ...settled,
          id: "usd-1",
          amount: 10000,
          currency: "usd",
          refund_amount: 1250,
        },
        {
          ...settled,
          id: "usd-2",
          amount: 5000,
          currency: "usd",
          refund_amount: 0,
        },
        {
          ...settled,
          id: "jpy-1",
          amount: 2500,
          currency: "jpy",
          refund_amount: 500,
        },
        {
          ...settled,
          id: "pending",
          amount: 90000,
          currency: "usd",
          status: "pending",
        },
      ],
      error: null,
    });
    const reads = {
      profiles: createQueryMock({
        data: { id: "profile-1", user_id: "user-1" },
        error: null,
      }),
      account_links: createQueryMock({
        data: { party_id: "party-1" },
        error: null,
      }),
      donors: createQueryMock({
        data: [{ id: "donor-1", name: "Ada" }],
        error: null,
      }),
      donations: activity,
    };
    getAdminClientMock.mockReturnValue({
      client: { from: (table: keyof typeof reads) => reads[table] },
      error: null,
    });
    const response = await downloadGivingActivity(
      request("/api/donor/statements/2026"),
      { params: Promise.resolve({ year: "2026" }) },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(response.headers.get("content-disposition")).toContain(
      "giving-statement-2026.txt",
    );
    const text = await response.text();
    expect(text).toContain("2026 Giving activity");
    expect(text).toContain("USD\t$150.00\t$12.50");
    expect(text).toContain("JPY\t¥2,500\t¥500");
    expect(text).toContain("usd-1\tWater\tUSD\t$100.00\t$12.50");
    expect(text).not.toContain("pending");
    expect(text).not.toMatch(/tax.deductible|giving statement/i);
    expect(activity.eq).toHaveBeenCalledWith("tenant_id", "tenant-1");
    expect(activity.eq).toHaveBeenCalledWith("donor_id", "donor-1");
  });
});
