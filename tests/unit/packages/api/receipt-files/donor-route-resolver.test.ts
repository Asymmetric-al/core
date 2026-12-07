import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  const profiles = {
    select: () => profiles,
    eq: () => profiles,
    single: async () =>
      input.profile
        ? { data: { id: PROFILE }, error: null }
        : { data: null, error: { code: "PGRST116", message: "no rows" } },
  };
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
  h.adminFrom.mockImplementation((table: string) => {
    const query = {
      select: () => query,
      eq: () => query,
      limit: () => query,
      single: async () =>
        table === "profiles"
          ? {
              data: {
                id: PROFILE,
                user_id: USER,
                email: null,
                first_name: null,
                last_name: null,
                full_name: null,
                display_name: null,
                phone: null,
                avatar_url: null,
              },
              error: null,
            }
          : { data: null, error: { code: "PGRST116", message: "no rows" } },
      maybeSingle: async () => ({ data: null, error: null }),
    };
    return query;
  });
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
