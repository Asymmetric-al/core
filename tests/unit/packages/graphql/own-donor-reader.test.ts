import { beforeEach, describe, expect, it, vi } from "vitest";

import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";
import { createGraphQLHandler } from "../../../../packages/graphql/handler";
import { membershipsForRole } from "../../../fixtures/auth-memberships";

type Row = Record<string, unknown>;

const TENANT = "00000000-0000-4000-8000-0000000001a1";
const OTHER_TENANT = "00000000-0000-4000-8000-0000000001a2";
const USER_1 = "00000000-0000-4000-8000-0000000001b1";
const USER_2 = "00000000-0000-4000-8000-0000000001b2";

const fake = vi.hoisted(() => ({
  client: null as unknown,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: fake.client, error: null }),
}));
vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
}));
vi.mock(import("@asym/auth/context"), async (importOriginal) => ({
  ...(await importOriginal()),
  getAuthContext: async () => ({
    userId: USER_1,
    profileId: "00000000-0000-4000-8000-0000000001c1",
    email: null,
    tenantId: TENANT,
    isAuthenticated: true,
    role: "donor",
    memberships: membershipsForRole("donor", TENANT),
    assignment: {
      assignmentId: "00000000-0000-4000-8000-0000000001d1",
      membershipRole: "donor",
      tenantId: TENANT,
      userId: USER_1,
      revision: "1",
      staffRole: null,
      isTenantAdmin: false,
    },
    assignmentDenial: null,
  }),
}));

const link = (tenant_id: string, user_id: string, party_id: string) => ({
  tenant_id,
  user_id,
  party_id,
});
const donor = (id: string, tenant_id: string, party_id: string) => ({
  id,
  tenant_id,
  party_id,
});
const gift = (id: string, tenant_id: string, donor_id: string) => ({
  id,
  tenant_id,
  donor_id,
  amount: 2500,
  currency: "usd",
  status: "completed",
  created_at: "2026-12-01T00:00:00.000Z",
  intake_format: null,
});

const ELSEWHERE = {
  links: [link(OTHER_TENANT, USER_1, "party-elsewhere")],
  donors: [donor("donor-elsewhere", OTHER_TENANT, "party-elsewhere")],
  gifts: [gift("gift-elsewhere", OTHER_TENANT, "donor-elsewhere")],
};

function databaseWithFlatGiftRows(links: Row[], donors: Row[], gifts: Row[]) {
  const tables = strictTableClient({
    account_links: [...ELSEWHERE.links, ...links],
    donors: [...ELSEWHERE.donors, ...donors],
    donations: [...ELSEWHERE.gifts, ...gifts],
  });
  return {
    calls: tables.calls,
    from(table: string) {
      const query = tables.from(table);
      return table === "donations"
        ? { select: () => query.select("*") }
        : query;
    },
  };
}

async function myDonations(links: Row[], donors: Row[], gifts: Row[]) {
  fake.client = databaseWithFlatGiftRows(links, donors, gifts);
  const response = await createGraphQLHandler().POST(
    new Request("http://localhost/api/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "{ myDonations { id tenantId amount } }" }),
    }),
  );
  return (await response.json()) as {
    data?: { myDonations: { id: string; tenantId: string }[] | null } | null;
    errors?: { message: string }[];
  };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("GraphQL's myDonations reads only the caller's own donor (AL-2671 T-A5)", () => {
  it("returns no gift for a caller with no link in the organization, although another login's lone link there names a donor with gifts, and the caller's own link in another organization names one", async () => {
    const body = await myDonations(
      [link(TENANT, USER_2, "party-2")],
      [donor("donor-2", TENANT, "party-2")],
      [gift("gift-2", TENANT, "donor-2")],
    );

    expect(body.errors).toBeUndefined();
    expect(body.data?.myDonations).toEqual([]);
  });

  it("returns the caller's own donor's gifts and none of another login's donor in the same organization", async () => {
    const body = await myDonations(
      [link(TENANT, USER_1, "party-1"), link(TENANT, USER_2, "party-2")],
      [
        donor("donor-1", TENANT, "party-1"),
        donor("donor-2", TENANT, "party-2"),
      ],
      [gift("gift-1", TENANT, "donor-1"), gift("gift-2", TENANT, "donor-2")],
    );

    expect(body.errors).toBeUndefined();
    expect(body.data?.myDonations).toEqual([
      { id: "gift-1", tenantId: TENANT, amount: 2500 },
    ]);
  });
});
