import { callerHeaders, callerFetch } from "./organization-funds-fixture";
import type { Caller } from "./organization-funds-fixture";
/**
 * Council round 1 on WP2a, F8: Mission Control's users list reads the
 * tenant's people through `public.tenant_member_directory` on the caller's
 * own token (plan 5.1), with the columns the screen shows, filtered and paged
 * by the database. It never touches the service-key client, so it returns no
 * `profiles.*` and nothing the directory does not.
 */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GET } from "../../../../../packages/api/src/admin/users";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const ROW = "00000000-0000-4000-8000-00000000a0a1";

const h = vi.hoisted(() => ({
  serviceKeyUsed: vi.fn(),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({
    client: new Proxy(
      {},
      {
        get: (_target, key) => {
          h.serviceKeyUsed(String(key));
          throw new Error(`service-key client used: ${String(key)}`);
        },
      },
    ),
    error: null,
  }),
}));

function sessionClient(result: { data: unknown; error: unknown }) {
  const calls: {
    body: unknown;
    query: [string, string][];
    headers: Headers;
  }[] = [];

  transport.mockImplementation(
    callerFetch(
      caller,
      async (url, request) => {
        if (
          url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
          url.pathname !== "/rest/v1/rpc/tenant_member_directory" ||
          request.method !== "POST"
        ) {
          throw new Error(`Unexpected directory request ${url.pathname}`);
        }

        calls.push({
          body: await request.json(),
          query: [...url.searchParams],
          headers: request.headers,
        });

        return Response.json(result.error ?? result.data, {
          status: result.error === null ? 200 : 400,
        });
      },
      "directory-fixture",
    ),
  );
  vi.stubGlobal("fetch", transport);

  return { calls };
}

const transport = vi.fn<typeof fetch>();

const directoryRow = {
  membership_id: ROW,
  user_id: "00000000-0000-4000-9000-000000000001",
  profile_id: "00000000-0000-4000-8000-000000000001",
  display_name: "Blair Admin",
  email: "blair@example.org",
  role: "staff",
  staff_role: "development",
  is_tenant_admin: true,
  updated_at: "2026-11-23T00:00:00.000Z",
};

const caller: Caller = {
  userId: "00000000-0000-4000-9000-000000000001",
  email: null,
  tenantId: TENANT,
  role: "staff",
  staffRole: "development",
  isTenantAdmin: true,
  assignmentId: ROW,
  profileId: "00000000-0000-4000-8000-000000000001",
  revision: "1",
};

const list = (query: string) =>
  GET(
    new NextRequest(`https://admin.example.test/api/admin/users?${query}`, {
      headers: callerHeaders(caller, "directory-fixture"),
    }),
  );

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});

describe("the Mission Control users list (council round 1 on WP2a, F8)", () => {
  it("reads the member directory on the caller's token, under the resolved row, filtered and paged in SQL", async () => {
    const session = sessionClient({ data: [directoryRow], error: null });

    const setHeader = vi.spyOn(Headers.prototype, "set");
    const response = await list("role=admin&limit=10&offset=20");

    expect(response.status).toBe(200);
    expect(h.serviceKeyUsed).not.toHaveBeenCalled();
    expect(
      setHeader.mock.calls.filter(
        ([name]) => name.toLowerCase() === "x-asym-assignment",
      ),
    ).toEqual([]);
    expect(session.calls).toHaveLength(1);
    const [call] = session.calls;
    expect(call?.body).toEqual({ p_tenant_id: TENANT });
    expect(call?.query).toEqual([
      ["role", "eq.staff"],
      ["is_tenant_admin", "eq.true"],
      ["order", "display_name.asc.nullslast,membership_id.asc"],
      ["offset", "20"],
      ["limit", "10"],
    ]);
    expect(call?.headers.get("authorization")).toBe("Bearer directory-fixture");
    expect(call?.headers.get("x-asym-tenant")).toBe(TENANT);
    expect(call?.headers.get("x-asym-assignment")).toBe(ROW);
    await expect(response.json()).resolves.toHaveProperty("users", [
      {
        id: directoryRow.profile_id,
        user_id: directoryRow.user_id,
        membership_id: ROW,
        display_name: "Blair Admin",
        email: "blair@example.org",
        tenant_id: TENANT,
        role: "admin",
        staff_role: "development",
        is_tenant_admin: true,
        updated_at: "2026-11-23T00:00:00.000Z",
      },
    ]);
  });

  it.each([
    [
      "staff",
      [
        ["eq", "role", "staff"],
        ["eq", "is_tenant_admin", false],
      ],
    ],
    [
      "finance",
      [
        ["eq", "role", "staff"],
        ["eq", "staff_role", "finance"],
      ],
    ],
    [
      "mobilizers",
      [
        ["eq", "role", "staff"],
        ["eq", "staff_role", "mobilizer"],
      ],
    ],
    ["donor", [["eq", "role", "donor"]]],
    ["", []],
  ] as const)("asks the database for the label %j", async (label, filters) => {
    const session = sessionClient({ data: [], error: null });
    await list(`limit=5${label ? `&role=${label}` : ""}`);
    expect(session.calls).toHaveLength(1);
    expect(
      session.calls[0]?.query.filter(([, value]) => value.startsWith("eq.")),
    ).toEqual(filters.map(([, column, value]) => [column, `eq.${value}`]));
  });

  it("lists nobody for super_admin or an unknown label, without a query", async () => {
    const session = sessionClient({ data: [], error: null });

    for (const label of ["super_admin", "events"]) {
      const response = await list(`role=${label}`);
      await expect(response.json()).resolves.toEqual({ users: [] });
    }

    expect(session.calls).toEqual([]);
  });

  it("answers 403 when the directory refuses the caller", async () => {
    sessionClient({
      data: null,
      error: {
        code: "42501",
        message:
          "Forbidden: the member directory requires a live staff membership in this tenant.",
      },
    });
    expect((await list("limit=5")).status).toBe(403);
  });
});
