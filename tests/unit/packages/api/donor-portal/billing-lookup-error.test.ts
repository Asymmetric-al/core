import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  GET as paymentMethodsGET,
  POST as billingPortalPOST,
} from "../../../../../packages/api/src/donor-portal/billing";

const state = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  getAdminClient: vi.fn(),
}));

vi.mock(import("@asym/auth/context"), async (importOriginal) => ({
  ...(await importOriginal()),
  getAuthContext: state.getAuthContext,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: state.getAdminClient,
}));

const root = fileURLToPath(new URL("../../../../../", import.meta.url));
const TENANT = "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a";
const PROFILE = "00000000-0000-4000-8000-0000000000aa";

function donorAuthContext() {
  return {
    isAuthenticated: true,
    userId: "user-donor",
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
      userId: "user-donor",
      tenantId: TENANT,
      revision: "r1",
      membershipRole: "donor" as const,
      staffRole: null,
      isTenantAdmin: false,
    },
    assignmentDenial: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.getAuthContext.mockResolvedValue(donorAuthContext());
  state.getAdminClient.mockReturnValue({
    client: null,
    error: "Unexpected privileged read",
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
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
              headers: { authorization: "Bearer fixture" },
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
              headers: { authorization: "Bearer fixture" },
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
              headers: { authorization: "Bearer fixture" },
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
              headers: { authorization: "Bearer fixture" },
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
            url.searchParams.get("user_id") !== "eq.user-donor" ||
            request.headers.get("authorization") !== "Bearer fixture" ||
            request.headers.get("x-asym-tenant") !== TENANT ||
            request.headers.get("x-asym-assignment") !==
              donorAuthContext().assignment.assignmentId
          ) {
            throw new Error(`Unexpected billing request ${url.pathname}`);
          }

          return Response.json({ message: lookupMessage }, { status: 400 });
        });

        vi.stubGlobal("fetch", ownership);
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
