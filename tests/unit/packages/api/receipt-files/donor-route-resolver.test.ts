import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import { ROLE_CLASS_HEADER } from "../../../../../packages/auth/request-headers";

const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const PROFILE = "33333333-3333-4333-8333-333333333333";
const GIFT = "77777777-7777-4777-8777-777777777777";
const TOKEN = "caller-jwt";
const URL_OF_GIFT = `https://donor.asymmetric.al/api/donor/receipt-files/${GIFT}`;

const row = (id: string, role: string, staffRole: string | null) => ({
  id,
  user_id: USER,
  tenant_id: TENANT,
  role,
  staff_role: staffRole,
  is_tenant_admin: false,
  updated_at: "2026-12-01T00:00:00Z",
});
const STAFF_ONLY = [
  row("44444444-4444-4444-8444-444444444444", "staff", "finance"),
];
const WORKER_ONLY = [
  row("55555555-5555-4555-8555-555555555555", "missionary", null),
];
const DONOR_ONLY = [row("66666666-6666-4666-8666-666666666666", "donor", null)];

const h = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  createClient: vi.fn(),
  getSupabasePublicConfig: vi.fn(),
  adminFrom: vi.fn(),
  adminRpc: vi.fn(),
  adminStorage: vi.fn(),
}));

vi.mock("@supabase/ssr", () => ({ createServerClient: h.createServerClient }));
vi.mock("@supabase/supabase-js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createClient: h.createClient,
}));
vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: h.getSupabasePublicConfig,
}));
vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({
    client: {
      from: h.adminFrom,
      rpc: h.adminRpc,
      storage: { from: h.adminStorage },
    },
    error: null,
  }),
}));

function callerClient(input: {
  rows: ReturnType<typeof row>[];
  profile: boolean;
}) {
  const profiles = strictTableClient({
    profiles: [
      { id: "foreign-profile", user_id: "another-user" },
      ...(input.profile ? [{ id: PROFILE, user_id: USER }] : []),
    ],
  }).from("profiles");
  return {
    auth: {
      getUser: async (token?: string) =>
        token === TOKEN
          ? {
              data: { user: { id: USER, email: "pat@example.test" } },
              error: null,
            }
          : { data: { user: null }, error: { message: "no session" } },
    },
    from: (table: string) => {
      if (table !== "profiles") throw new Error(`unexpected table ${table}`);
      return profiles;
    },
    rpc: async (fn: string) =>
      fn === "current_user_assignments"
        ? { data: input.rows, error: null }
        : { data: null, error: { message: `unexpected rpc ${fn}` } },
  };
}

function adminReads() {
  return h.adminFrom.mock.calls.map(([table]) => String(table));
}

async function throughDonorProxy() {
  const { proxy } = await import("../../../../../apps/donor/proxy");
  const response = await proxy({
    headers: new Headers({ authorization: `Bearer ${TOKEN}` }),
    nextUrl: new URL(URL_OF_GIFT),
    cookies: { getAll: () => [], set: vi.fn(), get: vi.fn() },
  } as never);
  const names = response.headers.get("x-middleware-override-headers");
  expect(names, "the donor proxy hands the request on").not.toBeNull();
  const forwarded = new Headers();
  for (const name of names!.split(",")) {
    const value = response.headers.get(`x-middleware-request-${name}`);
    if (value !== null) forwarded.set(name, value);
  }
  return forwarded;
}

async function download(caller: ReturnType<typeof callerClient>) {
  h.createClient.mockImplementation(() => caller);
  const headers = await throughDonorProxy();
  expect(headers.get(ROLE_CLASS_HEADER)).toBe("donor");
  const { GET } =
    await import("../../../../../apps/donor/app/api/donor/receipt-files/[postedGiftId]/route");
  return GET(new NextRequest(URL_OF_GIFT, { headers }), {
    params: Promise.resolve({ postedGiftId: GIFT }),
  });
}

beforeEach(() => {
  vi.stubEnv("E2E_AUTH_BYPASS", "");
  h.getSupabasePublicConfig.mockReturnValue({
    url: "https://example.supabase.co",
    key: "anon-key",
    keyType: "anon",
  });
  h.createServerClient.mockReturnValue({
    auth: { getUser: async () => ({ data: { user: null } }) },
  });
  const tables = strictTableClient({
    profiles: [
      { id: PROFILE, user_id: USER },
      { id: "other-profile", user_id: "another-user" },
    ],
    account_links: [
      { tenant_id: "another-tenant", user_id: USER, party_id: "foreign-party" },
      { tenant_id: TENANT, user_id: "another-user", party_id: "another-party" },
    ],
    donors: [
      { id: "other-donor", tenant_id: TENANT, party_id: "another-party" },
    ],
  });
  h.adminFrom.mockImplementation((table: string) => tables.from(table));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("AL-2681 P4b the donor receipt-file route through the real resolver (note 1)", () => {
  it.each([
    ["staff only", { rows: STAFF_ONLY, profile: true }],
    ["a worker only", { rows: WORKER_ONLY, profile: true }],
    ["with no profile", { rows: DONOR_ONLY, profile: false }],
  ])(
    "a signed-in login that is %s gets the donor surface's own refusal before any receipt table is read",
    async (_who, input) => {
      const response = await download(callerClient(input));

      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "Unauthorized" });
      expect(adminReads()).toEqual([]);
      expect(h.adminRpc).not.toHaveBeenCalled();
      expect(h.adminStorage).not.toHaveBeenCalled();
    },
  );

  it("a donor login passes the same guard: with no donor record it gets the unknown-id 404 after reading only who it is", async () => {
    const response = await download(
      callerClient({ rows: DONOR_ONLY, profile: true }),
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "Receipt file not found.",
    });
    expect(adminReads()).toEqual(["profiles", "account_links"]);
    expect(h.adminRpc).not.toHaveBeenCalled();
    expect(h.adminStorage).not.toHaveBeenCalled();
  });
});

it("refuses a bookmarked PDF of the donor's own gift while its successor is pending, before any Storage access", async () => {
  const own = "00000000-0000-4000-8000-000000000009";
  const tables = strictTableClient({
    profiles: [{ id: PROFILE, user_id: USER }],
    account_links: [{ tenant_id: TENANT, user_id: USER, party_id: "my-party" }],
    donors: [{ tenant_id: TENANT, party_id: "my-party", id: own }],
    gift_receipt_facts: [
      {
        id: "facts",
        tenant_id: TENANT,
        posted_gift_id: GIFT,
        donor_id: own,
        receipt_number: 10,
        facts_version: 1,
      },
    ],
    gift_receipt_files: [
      {
        tenant_id: TENANT,
        facts_id: "facts",
        status: "ready",
        receipt_file_reissue_pending: true,
      },
    ],
  });
  h.adminFrom.mockImplementation((table: string) => tables.from(table));
  const response = await download(
    callerClient({ rows: DONOR_ONLY, profile: true }),
  );
  expect(response.status).toBe(409);
  expect((await response.json()).code).toBe("receipt_awaiting_safe_reissue");
  expect(h.adminStorage).not.toHaveBeenCalled();
});

it.each(["", "/donor"])(
  "a bookmarked text receipt under %s directs a posted gift to the current authenticated PDF route",
  async (prefix) => {
    const tables = strictTableClient({
      profiles: [{ id: PROFILE, user_id: USER }],
      account_links: [
        { tenant_id: TENANT, user_id: USER, party_id: "my-party" },
      ],
      donors: [{ id: "donor-a", tenant_id: TENANT, party_id: "my-party" }],
    });
    h.adminFrom.mockImplementation((name: string) => {
      if (name !== "donations") return tables.from(name);
      const query = {
        select: (columns: string) => {
          expect(columns).toContain("posted_gifts");
          return query;
        },
        limit: () => query,
        eq: () => query,
        single: async () => ({
          data: {
            id: GIFT,
            posted_receipts: [{ id: GIFT }],
            status: "completed",
          },
          error: null,
        }),
      };
      return query;
    });
    h.createClient.mockImplementation(() =>
      callerClient({ rows: DONOR_ONLY, profile: true }),
    );
    const headers = await throughDonorProxy();
    const { GET } =
      await import("../../../../../packages/api/src/donor-portal/receipts");
    const address = "http://localhost" + prefix + "/api/donor/receipts/" + GIFT;
    const response = await GET(new NextRequest(address, { headers }), {
      params: Promise.resolve({ donationId: GIFT }),
    });
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location")!, address).pathname).toBe(
      prefix + "/api/donor/receipt-files/" + GIFT,
    );
    expect(await response.text()).toBe("");
    expect(h.adminStorage).not.toHaveBeenCalled();
  },
);
