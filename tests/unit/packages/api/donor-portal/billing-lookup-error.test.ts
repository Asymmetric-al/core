import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

const state = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  getAdminClient: vi.fn(),
  session: vi.fn(),
}));

vi.mock(import("@asym/auth/context"), async (importOriginal) => ({
  ...(await importOriginal()),
  getAuthContext: state.getAuthContext,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: state.getAdminClient,
}));

vi.mock(
  import("../../../../../packages/api/src/shared/request-session-client"),
  async (original) => ({
    ...(await original()),
    createRequestSessionClient: state.session,
  }),
);

vi.mock("@asym/lib/monitoring/sentry", () => ({
  captureError: vi.fn(),
}));

import {
  GET as paymentMethodsGET,
  POST as billingPortalPOST,
} from "../../../../../packages/api/src/donor-portal/billing";

import { getDonorRecurring } from "../../../../../packages/api/src/donor-portal/recurring-routes";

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

it("returns the donor's monthly commitments only on their session and forbids storage of the response", async () => {
  const rpc = vi.fn(async () => ({ data: [], error: null }));
  state.session.mockResolvedValue({ rpc });

  const response = await getDonorRecurring(
    new NextRequest("https://donor.example.test/api/donor/recurring", {
      headers: { authorization: "Bearer caller-token" },
    }),
  );

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ commitments: [], nextCursor: null });
  expect(rpc).toHaveBeenCalledWith(
    "donor_recurring_commitments",
    expect.objectContaining({ p_tenant: TENANT }),
  );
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
        state.session.mockResolvedValue(
          strictTableClient(
            {},
            { failures: { account_links: { message: lookupMessage } } },
          ),
        );
        const response = await call();
        const body = (await response.json()) as Record<string, unknown>;

        expect(response.status).toBe(500);
        expect(state.getAdminClient).not.toHaveBeenCalled();
        expect(body.error).toBe("Internal error");
        expect(body.requestId).toBeTypeOf("string");
        expect(JSON.stringify(body)).not.toContain(lookupMessage);
        expect(JSON.stringify(body)).not.toContain("Unauthorized");
        expect(JSON.stringify(body)).not.toContain("Forbidden");
      } finally {
        consoleError.mockRestore();
      }
    },
  );
});
