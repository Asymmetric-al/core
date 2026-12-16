import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import { ROLE_CLASS_HEADER } from "../../../../../packages/auth/request-headers";

const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const PROFILE = "33333333-3333-4333-8333-333333333333";
const GIFT = "77777777-7777-4777-8777-777777777777";
const FACTS = "88888888-8888-4888-8888-888888888888";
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
  sessionRpc: vi.fn(),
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
      if (table !== "profiles") {
        throw new Error(`unexpected table ${table}`);
      }

      return profiles;
    },
    rpc: async (fn: string, args?: Record<string, unknown>) =>
      fn === "current_user_assignments"
        ? { data: input.rows, error: null }
        : h.sessionRpc(fn, args),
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

    if (value !== null) {
      forwarded.set(name, value);
    }
  }

  return forwarded;
}

async function download(caller: ReturnType<typeof callerClient>) {
  h.createClient.mockReturnValue(caller);
  h.createServerClient.mockReturnValue(caller);
  const headers = await throughDonorProxy();
  expect(headers.get(ROLE_CLASS_HEADER)).toBe("donor");

  const { GET } =
    await import("../../../../../apps/donor/app/api/donor/receipt-files/[postedGiftId]/route");

  return await GET(new NextRequest(URL_OF_GIFT, { headers }), {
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
  h.sessionRpc.mockResolvedValue({ data: [], error: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("AL-2681 RC1-7 the donor receipt-file route through the real resolver", () => {
  it.each([
    ["staff only", { rows: STAFF_ONLY, profile: true }],
    ["a worker only", { rows: WORKER_ONLY, profile: true }],
    ["with no profile", { rows: DONOR_ONLY, profile: false }],
  ])(
    "a signed-in login that is %s gets the donor surface's own refusal before any receipt RPC or Storage is called",
    async (_who, input) => {
      const response = await download(callerClient(input));

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
      expect(adminReads()).toEqual([]);
      expect(h.adminRpc).not.toHaveBeenCalled();
      expect(h.sessionRpc).not.toHaveBeenCalled();
      expect(h.adminStorage).not.toHaveBeenCalled();
    },
  );

  it("a donor login passes the guard: with no donor record or unowned gift it gets uniform 404 via caller-session RPC with zero service-role DB reads", async () => {
    const response = await download(
      callerClient({ rows: DONOR_ONLY, profile: true }),
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: "Receipt file not found.",
    });
    expect(h.sessionRpc).toHaveBeenCalledWith(
      "donor_own_receipt_file_download",
      { p_posted_gift_id: GIFT },
    );
    expect(adminReads()).toEqual([]);
    expect(h.adminRpc).not.toHaveBeenCalled();
    expect(h.adminStorage).not.toHaveBeenCalled();
  });

  it("refuses a bookmarked PDF of the donor's own gift while its successor is pending, before any Storage access", async () => {
    h.sessionRpc.mockResolvedValue({
      data: [
        {
          file_state: "reissuing",
          pending_reason: "awaiting_safe_reissue",
          facts_id: FACTS,
          facts_version: 1,
          receipt_number: 10,
          storage_key: null,
          sha256: null,
          byte_size: null,
          requires_projection_check: true,
          expected_projection_digests: [],
        },
      ],
      error: null,
    });

    const response = await download(
      callerClient({ rows: DONOR_ONLY, profile: true }),
    );

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("receipt_awaiting_safe_reissue");
    expect(adminReads()).toEqual([]);
    expect(h.adminRpc).not.toHaveBeenCalled();
    expect(h.adminStorage).not.toHaveBeenCalled();
  });
});
