import { serverEnv } from "@asym/env";
import { getAdminClient } from "@asym/database/supabase/admin";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { JsonObject } from "@asym/database/types";
import { z } from "zod";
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

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "donor-receipt-fixture");
});

const h = {
  adminFrom: vi.fn<(name: string) => void>(),
  sessionRpc:
    vi.fn<(name: string, args: JsonObject) => { data: JsonObject[] }>(),
  adminRpc: vi.fn(),
  adminStorage: vi.fn(),
};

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

  return vi.fn<typeof fetch>(async (source, init) => {
    const request = new Request(source, init);
    const { pathname, searchParams } = new URL(request.url);
    const token = request.headers.get("authorization");

    if (
      new URL(request.url).origin !==
      (token === "Bearer donor-receipt-fixture"
        ? serverEnv.NEXT_PUBLIC_SUPABASE_URL
        : process.env.NEXT_PUBLIC_SUPABASE_URL)
    ) {
      throw new Error("Unexpected database destination");
    }

    if (token === `Bearer ${TOKEN}`) {
      if (request.method === "GET" && pathname === "/auth/v1/user") {
        return Response.json({ id: USER, email: "pat@example.test" });
      }

      if (
        request.method === "GET" &&
        pathname === "/rest/v1/profiles" &&
        searchParams.get("user_id") === `eq.${USER}` &&
        searchParams.get("select") === "id"
      ) {
        const { data, error } = await profiles
          .select("id")
          .eq("user_id", USER)
          .single();

        return Response.json(error ?? data, {
          status: error === null ? 200 : 406,
        });
      }

      if (
        request.method === "POST" &&
        pathname === "/rest/v1/rpc/current_user_assignments"
      ) {
        return Response.json(input.rows);
      }

      if (
        request.method === "POST" &&
        pathname === "/rest/v1/rpc/donor_own_receipt_file_download" &&
        request.headers.get("x-asym-tenant") === TENANT &&
        request.headers.get("x-asym-assignment") === DONOR_ONLY[0]?.id &&
        request.headers.get("apikey") === "anon-key"
      ) {
        const args = z
          .strictObject({ p_posted_gift_id: z.literal(GIFT) })
          .parse(await request.json());

        return Response.json(
          h.sessionRpc("donor_own_receipt_file_download", args).data,
        );
      }

      throw new Error(`Unexpected donor request ${pathname}`);
    }

    if (token !== "Bearer donor-receipt-fixture") {
      throw new Error(`Unexpected credential on ${pathname}`);
    }

    if (pathname.startsWith("/rest/v1/rpc/")) {
      h.adminRpc(pathname);
    }

    if (pathname.startsWith("/storage/v1/")) {
      h.adminStorage(pathname);
    }

    if (pathname.startsWith("/rest/v1/")) {
      h.adminFrom(pathname);
    }

    throw new Error(`Unexpected admin request ${pathname}`);
  });
}

function adminReads() {
  return h.adminFrom.mock.calls.map(([table]) => table);
}

async function throughDonorProxy() {
  const { proxy } = await import("../../../../../apps/donor/proxy");

  const response = await proxy(
    new NextRequest(URL_OF_GIFT, {
      headers: { authorization: `Bearer ${TOKEN}` },
    }),
  );

  const names = response.headers.get("x-middleware-override-headers");
  expect(names, "the donor proxy hands the request on").not.toBeNull();
  assert.isNotNull(names);
  const forwarded = new Headers();

  for (const name of names.split(",")) {
    const value = response.headers.get(`x-middleware-request-${name}`);

    if (value !== null) {
      forwarded.set(name, value);
    }
  }

  return forwarded;
}

async function download(caller: ReturnType<typeof callerClient>) {
  vi.stubGlobal("fetch", caller);
  const headers = await throughDonorProxy();
  expect(headers.get(ROLE_CLASS_HEADER)).toBe("donor");

  const { GET } =
    await import("../../../../../apps/donor/app/api/donor/receipt-files/[postedGiftId]/route");

  const { client } = getAdminClient();
  assert.isNotNull(client);
  const tables = vi.spyOn(client, "from");
  const storage = vi.spyOn(client.storage, "from");
  const rpc = vi.spyOn(client, "rpc");

  const response = await GET(new NextRequest(URL_OF_GIFT, { headers }), {
    params: Promise.resolve({ postedGiftId: GIFT }),
  });

  expect(tables.mock.calls.map(([table]) => table)).toEqual(adminReads());
  expect(storage).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();

  for (const result of caller.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error(`Unexpected receipt request: ${String(result.value)}`, {
        cause: result.value,
      });
    }
  }

  return response;
}

beforeEach(() => {
  vi.stubEnv("E2E_AUTH_BYPASS", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");

  h.sessionRpc.mockReturnValue({ data: [] });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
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
    expect(h.sessionRpc).toHaveBeenCalledExactlyOnceWith(
      "donor_own_receipt_file_download",
      { p_posted_gift_id: GIFT },
    );
    expect(adminReads()).toEqual([]);
    expect(h.adminRpc).not.toHaveBeenCalled();
    expect(h.adminStorage).not.toHaveBeenCalled();
  });

  it("refuses a bookmarked PDF of the donor's own gift while its successor is pending, before any Storage access", async () => {
    h.sessionRpc.mockReturnValue({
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
    });

    const response = await download(
      callerClient({ rows: DONOR_ONLY, profile: true }),
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toHaveProperty(
      "code",
      "receipt_awaiting_safe_reissue",
    );
    expect(h.sessionRpc).toHaveBeenCalledExactlyOnceWith(
      "donor_own_receipt_file_download",
      { p_posted_gift_id: GIFT },
    );
    expect(adminReads()).toEqual([]);
    expect(h.adminRpc).not.toHaveBeenCalled();
    expect(h.adminStorage).not.toHaveBeenCalled();
  });
});
