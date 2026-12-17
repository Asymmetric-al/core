import type { Database } from "@asym/database/types";
import { callerFetch } from "../admin/organization-funds-fixture";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  afterAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import {
  GET as paymentMethodsGET,
  POST as billingPortalPOST,
} from "../../../../../packages/api/src/donor-portal/billing";
import { getDonorRecurring } from "../../../../../packages/api/src/donor-portal/recurring-routes";

const state = vi.hoisted(() => ({
  transport: vi.fn<typeof fetch>(),
  getAdminClient: vi.fn(),
}));

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "forbidden-billing-admin");
});

afterAll(() => vi.unstubAllEnvs());

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Catch the privileged billing client before its first ownership read. Transport cannot see an unused service client.
vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@supabase/supabase-js")>();

  return {
    ...sdk,
    createClient: (...args: Parameters<typeof sdk.createClient<Database>>) => {
      if (args[1] === "forbidden-billing-admin") {
        state.getAdminClient();
        throw new Error("Unexpected service-role client");
      }

      return sdk.createClient<Database>(...args);
    },
  };
});

const root = fileURLToPath(new URL("../../../../../", import.meta.url));
const TENANT = "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a";
const PROFILE = "00000000-0000-4000-8000-0000000000aa";

function donorAuthContext() {
  return {
    isAuthenticated: true,
    userId: "00000000-0000-4000-8000-000000000501",
    email: null,
    tenantId: TENANT,
    role: "donor" as const,
    profileId: PROFILE,
    memberships: [
      {
        tenantId: TENANT,
        role: "donor" as const,
        staffRole: null,
        isActive: true,
        isTenantAdmin: false,
      },
    ],
    assignment: {
      assignmentId: "00000000-0000-4000-8000-0000000000b1",
      userId: "00000000-0000-4000-8000-000000000501",
      tenantId: TENANT,
      revision: "r1",
      membershipRole: "donor" as const,
      staffRole: null,
      isTenantAdmin: false,
    },
    assignmentDenial: null,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();

  if (state.getAdminClient.mock.calls.length) {
    throw new Error("Unexpected billing admin client");
  }

  for (const result of state.transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected billing request", { cause: result.value });
    }
  }
});

test("returns the donor's monthly commitments only on their session and forbids storage of the response", async () => {
  const rpc = vi.fn<typeof fetch>(async () => Response.json([]));
  const actor = donorAuthContext();
  state.transport.mockImplementation(
    callerFetch(
      { ...actor, ...actor.assignment },
      async (_url, request) => await rpc(request),
      "caller-token",
    ),
  );
  vi.stubGlobal("fetch", state.transport);

  const response = await getDonorRecurring(
    new NextRequest("https://donor.example.test/api/donor/recurring", {
      headers: {
        authorization: "Bearer caller-token",
        "x-asym-role-class": "donor",
      },
    }),
  );

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({
    commitments: [],
    nextCursor: null,
  });
  expect(rpc).toHaveBeenCalledOnce();
  const call = rpc.mock.calls[0];
  assert.isDefined(call);
  const request = new Request(...call);
  const url = new URL(request.url);
  expect(request.method).toBe("POST");
  expect(url.origin).toBe(process.env.NEXT_PUBLIC_SUPABASE_URL);
  expect(url.pathname).toBe("/rest/v1/rpc/donor_recurring_commitments");
  expect(request.headers.get("authorization")).toBe("Bearer caller-token");
  expect(request.headers.get("x-asym-tenant")).toBe(TENANT);
  expect(request.headers.get("x-asym-assignment")).toBe(
    donorAuthContext().assignment.assignmentId,
  );
  await expect(request.json()).resolves.toEqual({
    p_tenant: TENANT,
    p_limit: 51,
  });
  expect(state.getAdminClient).not.toHaveBeenCalled();
  expect(response.headers.get("cache-control")).toContain("no-store");
});

describe("AL-2681 #2857 item 77: donor billing route returns 500 Internal error regardless of ownership lookup error text", () => {
  it("mounts GET /api/donor/payment-methods and POST /api/donor/billing-portal directly from the billing handler", () => {
    expect(
      readFileSync(
        `${root}apps/donor/app/api/donor/payment-methods/route.ts`,
        "utf-8",
      ).trim(),
    ).toBe('export { GET } from "@asym/api/donor-portal/billing";');
    expect(
      readFileSync(
        `${root}apps/donor/app/api/donor/billing-portal/route.ts`,
        "utf-8",
      ).trim(),
    ).toBe('export { POST } from "@asym/api/donor-portal/billing";');
  });

  it.each([
    [
      "GET /api/donor/payment-methods",
      "Unauthorized: upstream credentials rejected",
      () =>
        paymentMethodsGET(
          new NextRequest(
            "https://donor.example.test/api/donor/payment-methods",
            {
              method: "GET",
              headers: {
                authorization: "Bearer fixture",
                "x-asym-role-class": "donor",
              },
            },
          ),
        ),
    ],
    [
      "GET /api/donor/payment-methods",
      "Forbidden: policy denied ownership read",
      () =>
        paymentMethodsGET(
          new NextRequest(
            "https://donor.example.test/api/donor/payment-methods",
            {
              method: "GET",
              headers: {
                authorization: "Bearer fixture",
                "x-asym-role-class": "donor",
              },
            },
          ),
        ),
    ],
    [
      "POST /api/donor/billing-portal",
      "Unauthorized: upstream credentials rejected",
      () =>
        billingPortalPOST(
          new NextRequest(
            "https://donor.example.test/api/donor/billing-portal",
            {
              method: "POST",
              headers: {
                authorization: "Bearer fixture",
                "x-asym-role-class": "donor",
              },
            },
          ),
        ),
    ],
    [
      "POST /api/donor/billing-portal",
      "Forbidden: policy denied ownership read",
      () =>
        billingPortalPOST(
          new NextRequest(
            "https://donor.example.test/api/donor/billing-portal",
            {
              method: "POST",
              headers: {
                authorization: "Bearer fixture",
                "x-asym-role-class": "donor",
              },
            },
          ),
        ),
    ],
  ] as const)(
    "%s answers 500 Internal error when ownership lookup fails with %s",
    async (_label, lookupMessage, call) => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      try {
        const ownership = vi.fn<typeof fetch>(async (input, init) => {
          const request = new Request(input, init);
          const url = new URL(request.url);

          if (
            request.method !== "GET" ||
            url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
            url.pathname !== "/rest/v1/account_links" ||
            url.searchParams.get("select") !== "party_id" ||
            url.searchParams.get("tenant_id") !== `eq.${TENANT}` ||
            url.searchParams.get("user_id") !==
              "eq.00000000-0000-4000-8000-000000000501" ||
            request.headers.get("authorization") !== "Bearer fixture" ||
            request.headers.get("x-asym-tenant") !== TENANT ||
            request.headers.get("x-asym-assignment") !==
              donorAuthContext().assignment.assignmentId
          ) {
            throw new Error(`Unexpected billing request ${url.pathname}`);
          }

          return Response.json({ message: lookupMessage }, { status: 400 });
        });

        const actor = donorAuthContext();
        state.transport.mockImplementation(
          callerFetch(
            {
              ...actor,
              ...actor.assignment,
            },
            async (_url, request) => await ownership(request),
          ),
        );
        vi.stubGlobal("fetch", state.transport);
        const response = await call();
        expect(
          ownership.mock.settledResults.map((result) => result.type),
        ).toEqual(["fulfilled"]);
        expect(ownership).toHaveBeenCalledOnce();
        const body: unknown = await response.json();

        expect(response.status).toBe(500);
        expect(state.getAdminClient).not.toHaveBeenCalled();
        expect(body).toHaveProperty("error", "Internal error");
        expect(body).toHaveProperty("requestId", expect.any(String));
        expect(JSON.stringify(body)).not.toContain(lookupMessage);
        expect(JSON.stringify(body)).not.toContain("Unauthorized");
        expect(JSON.stringify(body)).not.toContain("Forbidden");
      } finally {
        consoleError.mockRestore();
      }
    },
  );
});
