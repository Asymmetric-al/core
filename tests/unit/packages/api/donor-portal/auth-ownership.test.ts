import { callerFetch } from "../admin/organization-funds-fixture";
import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "@asym/auth/e2e-auth";
import { getAuthContext } from "@asym/auth/context";
import type { SessionRpc } from "../admin/staff-clients";
import type { Database } from "@asym/database/types";
import { createServerClient } from "@supabase/ssr";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  GET as getDonorPortal,
  PATCH as patchDonorPortal,
} from "../../../../../packages/api/src/donor-portal";

const tenant = "00000000-0000-4000-8000-000000000001";
const assignment = "00000000-0000-4000-8000-000000000002";
const user = "00000000-0000-4000-8000-000000000003";
let role: "donor" | "staff";
const session = vi.fn<typeof fetch>();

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
  const client = createServerClient<Database>(
    "http://127.0.0.1:54321",
    "test-anon-key",
    {
      cookies: { getAll: () => [] },
    },
  );

  const prototype = Reflect.getPrototypeOf(client);

  if (
    !hasMethod(prototype, client, "from") ||
    !hasMethod(prototype, client, "rpc")
  ) {
    throw new Error("Session methods unavailable");
  }

  return {
    from: vi.spyOn(prototype, "from"),
    rpc: vi.spyOn<SessionRpc, "rpc">(prototype, "rpc"),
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

  const failed = session.mock.settledResults.filter(
    (result) => result.type !== "fulfilled",
  );

  if (failed.length > 0) {
    throw new Error("Unexpected offline request", { cause: failed });
  }
});

function request(path = "/api/donor/portal") {
  return new NextRequest(`https://donor.example.test${path}`, {
    headers: { authorization: "Bearer test-token", "x-asym-role-class": role },
  });
}

describe("donor portal auth and ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    observed = observeSession();
    role = "donor";
    transport.mockImplementation(async () => {
      throw new Error("Unexpected donor portal request");
    });
    session.mockImplementation(async (input, init) => {
      const req = new Request(input, init);

      if (new URL(req.url).origin !== "http://127.0.0.1:54321") {
        throw new Error("Unexpected caller origin");
      }

      return await callerFetch(
        {
          userId: user,
          tenantId: tenant,
          assignmentId: assignment,
          profileId: "profile-1",
          role,
          staffRole: role === "staff" ? "development" : null,
          isTenantAdmin: false,
          revision: "1",
          email: "donor@example.com",
        },
        async (_url, scoped) => await transport(scoped),
        "test-token",
      )(req);
    });
    vi.stubGlobal("fetch", session);
  });

  it("requires the donor role for the donor portal route", async () => {
    role = "staff";
    await expect(getAuthContext(request())).resolves.toMatchObject({
      profileId: "profile-1",
      role: "staff",
      isAuthenticated: true,
    });
    const response = await getDonorPortal(request());
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: "Forbidden: requires a donor membership",
    });
    expect(transport).not.toHaveBeenCalled();
  });

  it("returns the deterministic E2E donor portal snapshot when E2E bypass is active for synthetic e2e user", async () => {
    const originalBypass = process.env.E2E_AUTH_BYPASS;
    process.env.E2E_AUTH_BYPASS = "true";

    try {
      const value = await createE2EAuthCookieValue({
        userId: "e2e-donor-user",
        tenantId: tenant,
        profileId: "11111111-1111-1111-1111-111111111111",
        role: "donor",
        memberships: [
          {
            id: assignment,
            tenantId: tenant,
            role: "donor",
            staffRole: null,
            isTenantAdmin: false,
          },
        ],
      });

      const response = await getDonorPortal(
        new NextRequest("http://localhost:3000/api/donor/portal", {
          headers: { cookie: `${E2E_AUTH_COOKIE_NAMES.donor}=${value}` },
        }),
      );

      expect(session).not.toHaveBeenCalled();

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
        user_id: user,
        tenant_id: tenant,
      }),
      Response.json([{ party_id: "party-1" }]),
      Response.json([{ id: "donor-1", tenant_id: tenant }]),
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
          "x-asym-role-class": "donor",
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
        tenant,
        assignment,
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
        {
          select: "party_id",
          tenant_id: `eq.${tenant}`,
          user_id: `eq.${user}`,
        },
      ],
      [
        "GET",
        "/rest/v1/donors",
        {
          select: donorFields,
          tenant_id: `eq.${tenant}`,
          party_id: "eq.party-1",
          limit: "2",
        },
      ],
      ["POST", "/rest/v1/rpc/update_donor_portal_profile", {}],
    ]);
    await expect(requests[3]?.json()).resolves.toEqual({
      p_tenant_id: tenant,
      p_profile_patch: { first_name: "Ada" },
      p_donor_patch: {},
    });
    expect(response.status).toBe(500);
    const body: unknown = await response.json();
    expect(body).toMatchObject({ error: "Unable to update donor profile." });
    expect(body).toHaveProperty("requestId", expect.any(String));
  });
});
