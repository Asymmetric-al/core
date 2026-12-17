import { createServerClient } from "@supabase/ssr";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  GET as getDonorPortal,
  PATCH as patchDonorPortal,
} from "../../../../../packages/api/src/donor-portal";

const { getAuthContextMock, requireRoleMock } = vi.hoisted(() => ({
  getAuthContextMock: vi.fn(),
  requireRoleMock: vi.fn(),
}));

vi.mock("@asym/auth/context", () => ({
  getAuthContext: getAuthContextMock,
  requestScopeOf: (ctx: {
    tenantId?: string;
    assignment?: { assignmentId?: string };
  }) =>
    ctx.tenantId
      ? {
          tenantId: ctx.tenantId,
          assignmentId: ctx.assignment?.assignmentId ?? "assignment-1",
        }
      : null,
  requireAuth: vi.fn(),
  requireRole: requireRoleMock,
  requireCapability: requireRoleMock,
  requireTenantAdministrator: requireRoleMock,
  requireRoleClass: requireRoleMock,
}));

function hasMethod<T extends object, K extends keyof T>(
  prototype: unknown,
  instance: T,
  name: K,
): prototype is Pick<T, K> {
  if (
    prototype === null ||
    typeof prototype !== "object" ||
    typeof instance[name] !== "function"
  ) {
    return false;
  }

  const method = Object.getOwnPropertyDescriptor(prototype, name);

  return method
    ? method.value === instance[name]
    : hasMethod(Reflect.getPrototypeOf(prototype), instance, name);
}

function observeSession() {
  const client = createServerClient("http://127.0.0.1:54321", "test-anon-key", {
    cookies: { getAll: () => [] },
  });

  const prototype = Reflect.getPrototypeOf(client);

  if (
    !hasMethod(prototype, client, "from") ||
    !hasMethod(prototype, client, "rpc")
  ) {
    throw new Error("Session methods unavailable");
  }

  return {
    from: vi.spyOn(prototype, "from"),
    rpc: vi.spyOn(prototype, "rpc"),
  };
}

let observed: ReturnType<typeof observeSession>;
const transport = vi.fn<typeof fetch>();

afterEach(() => {
  vi.unstubAllGlobals();

  const issued =
    observed.from.mock.calls.length + observed.rpc.mock.calls.length;

  vi.restoreAllMocks();

  if (issued !== transport.mock.calls.length) {
    throw new Error("Donor client opened an unexpected query");
  }

  const failed = transport.mock.settledResults.filter(
    (result) => result.type !== "fulfilled",
  );

  if (failed.length > 0) {
    throw new Error("Unexpected offline request", { cause: failed });
  }
});

function request(path = "/api/donor/portal") {
  return new NextRequest(`https://donor.example.test${path}`, {
    headers: { authorization: "Bearer test-token" },
  });
}

describe("donor portal auth and ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    observed = observeSession();
    requireRoleMock.mockReturnValue(undefined);
    transport.mockImplementation(async () => {
      throw new Error("Unexpected donor portal request");
    });
    vi.stubGlobal("fetch", transport);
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

  it("returns the deterministic E2E donor portal snapshot when E2E bypass is active for synthetic e2e user", async () => {
    const originalBypass = process.env.E2E_AUTH_BYPASS;
    process.env.E2E_AUTH_BYPASS = "true";
    getAuthContextMock.mockResolvedValue({
      isAuthenticated: true,
      userId: "e2e-donor-user",
      tenantId: "00000000-0000-0000-0000-000000000001",
      role: "donor",
      memberships: [],
      profileId: "11111111-1111-1111-1111-111111111111",
      email: null,
    });
    requireRoleMock.mockReturnValue(undefined);

    try {
      const response = await getDonorPortal(request());

      const payload = z
        .object({
          portal: z.object({
            profile: z.object({ id: z.string(), displayName: z.string() }),
            donations: z.array(z.unknown()),
            recurringGifts: z.array(z.unknown()),
          }),
        })
        .parse(await response.json());

      expect(response.status).toBe(200);
      expect(payload.portal.profile).toMatchObject({
        id: "11111111-1111-1111-1111-111111111111",
        displayName: "Jordan Hale",
      });
      expect(payload.portal.donations.length).toBeGreaterThan(0);
      expect(payload.portal.recurringGifts.length).toBeGreaterThan(0);
    } finally {
      process.env.E2E_AUTH_BYPASS = originalBypass;
    }
  });

  it("returns a generic donor profile update error without exposing backend details (D-18, AL-2678 WP5 rest: the donor is read through the caller's account link and its Party, as a list of at most two)", async () => {
    const replies = [
      Response.json({
        id: "profile-1",
        user_id: "user-1",
        tenant_id: "tenant-1",
      }),
      Response.json([{ party_id: "party-1" }]),
      Response.json([{ id: "donor-1", tenant_id: "tenant-1" }]),
      Response.json(
        { message: "duplicate key value violates private constraint" },
        { status: 400 },
      ),
    ];

    const requests: Request[] = [];
    transport.mockImplementation(async (input, init) => {
      const req = new Request(input, init);
      const reply = replies.shift();

      const expected = [
        "GET /rest/v1/profiles",
        "GET /rest/v1/account_links",
        "GET /rest/v1/donors",
        "POST /rest/v1/rpc/update_donor_portal_profile",
      ];

      const url = new URL(req.url);

      if (
        url.origin !== "http://127.0.0.1:54321" ||
        `${req.method} ${url.pathname}` !== expected[requests.length]
      ) {
        throw new Error("Unexpected donor request");
      }

      if (!reply) {
        throw new Error("Unexpected additional donor request");
      }

      requests.push(req);

      return reply;
    });

    const response = await patchDonorPortal(
      new NextRequest("https://donor.example.test/api/donor/portal", {
        body: JSON.stringify({ firstName: "Ada" }),
        headers: {
          "Content-Type": "application/json",
          authorization: "Bearer test-token",
        },
        method: "PATCH",
      }),
    );

    expect(
      requests.map((req) => {
        const url = new URL(req.url);

        return [
          url.origin,
          req.headers.get("authorization"),
          req.headers.get("apikey"),
          req.headers.get("x-asym-tenant"),
          req.headers.get("x-asym-assignment"),
        ];
      }),
    ).toEqual(
      Array.from({ length: 4 }, () => [
        "http://127.0.0.1:54321",
        "Bearer test-token",
        "test-anon-key",
        "tenant-1",
        "assignment-1",
      ]),
    );
    const profileFields: unknown = expect.stringContaining("user_id");
    const donorFields: unknown = expect.stringContaining("id");
    expect(
      requests.map((req) => {
        const url = new URL(req.url);

        return [req.method, url.pathname, Object.fromEntries(url.searchParams)];
      }),
    ).toEqual([
      [
        "GET",
        "/rest/v1/profiles",
        { select: profileFields, id: "eq.profile-1" },
      ],
      [
        "GET",
        "/rest/v1/account_links",
        { select: "party_id", tenant_id: "eq.tenant-1", user_id: "eq.user-1" },
      ],
      [
        "GET",
        "/rest/v1/donors",
        {
          select: donorFields,
          tenant_id: "eq.tenant-1",
          party_id: "eq.party-1",
          limit: "2",
        },
      ],
      ["POST", "/rest/v1/rpc/update_donor_portal_profile", {}],
    ]);
    await expect(requests[3]?.json()).resolves.toEqual({
      p_tenant_id: "tenant-1",
      p_profile_patch: { first_name: "Ada" },
      p_donor_patch: {},
    });
    expect(response.status).toBe(500);
    const body: unknown = await response.json();
    expect(body).toMatchObject({ error: "Unable to update donor profile." });
    expect(body).toHaveProperty("requestId", expect.any(String));
  });
});
