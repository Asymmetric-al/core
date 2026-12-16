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
  test,
  vi,
} from "vitest";

import type { JsonObject } from "@asym/database/types";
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

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "donor-receipt-fixture");
});

const h = {
  adminFrom: vi.fn<ReturnType<typeof strictTableClient<JsonObject>>["from"]>(),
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

    if (request.method !== "GET" || !pathname.startsWith("/rest/v1/")) {
      throw new Error(`Unexpected receipt request ${pathname}`);
    }

    const table = pathname.slice("/rest/v1/".length);
    const query = h.adminFrom(table);

    for (const [column, value] of searchParams) {
      if (column === "select") {
        query.select(value);
      } else if (column === "limit" && (value === "1" || value === "2")) {
        query.limit(Number(value));
      } else if (
        column === "order" &&
        (value === "facts_version.desc" || value === "template_version.desc")
      ) {
        query.order(value.slice(0, -5), { ascending: false });
      } else if (value.startsWith("eq.")) {
        query.eq(column, value.slice(3));
      } else {
        throw new Error(`Unexpected donor filter ${column}`);
      }
    }

    const { data, error } =
      table === "profiles" ? await query.single() : await query;

    return Response.json(error ?? data, { status: error === null ? 200 : 400 });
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

  const tables = strictTableClient<JsonObject>({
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
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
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
      await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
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
    await expect(response.json()).resolves.toEqual({
      error: "Receipt file not found.",
    });
    expect(adminReads()).toEqual(["profiles", "account_links"]);
    expect(h.adminRpc).not.toHaveBeenCalled();
    expect(h.adminStorage).not.toHaveBeenCalled();
  });
});

test("refuses a bookmarked PDF of the donor's own gift while its successor is pending, before any Storage access", async () => {
  const own = "00000000-0000-4000-8000-000000000009";

  const tables = strictTableClient<JsonObject>({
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
  await expect(response.json()).resolves.toHaveProperty(
    "code",
    "receipt_awaiting_safe_reissue",
  );
  expect(h.adminStorage).not.toHaveBeenCalled();
});
