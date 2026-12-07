import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  getAdminClient: vi.fn(),
  session: vi.fn(),
  tenantError: null as { message: string } | null,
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

function makeSupabaseAdmin() {
  return {
    from: (table: string) => {
      if (table !== "account_links")
        throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: null,
                error: state.tenantError,
              }),
            }),
          }),
        }),
      };
    },
  };
}

beforeEach(() => {
  state.session.mockResolvedValue(makeSupabaseAdmin());
  state.tenantError = null;
  state.getAuthContext.mockReset();
  state.getAuthContext.mockResolvedValue(donorAuthContext());
  state.getAdminClient.mockReset();
  state.getAdminClient.mockImplementation(() => ({
    client: makeSupabaseAdmin(),
    error: null,
  }));
});

describe("AL-2681 #2857 item 77: donor billing route returns 500 Internal error regardless of ownership lookup error text", () => {
  it("mounts GET /api/donor/payment-methods and POST /api/donor/billing-portal directly from the billing handler", () => {
    expect(
      readFileSync(
        `${root}apps/donor/app/api/donor/payment-methods/route.ts`,
        "utf8",
      ).trim(),
    ).toBe('export { GET } from "@asym/api/donor-portal/billing";');
    expect(
      readFileSync(
        `${root}apps/donor/app/api/donor/billing-portal/route.ts`,
        "utf8",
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
        state.tenantError = { message: lookupMessage };
        const response = await call();
        const body = (await response.json()) as Record<string, unknown>;

        expect(response.status).toBe(500);
        expect(body.error).toBe("Internal error");
        expect(typeof body.requestId).toBe("string");
        expect(JSON.stringify(body)).not.toContain(lookupMessage);
        expect(JSON.stringify(body)).not.toContain("Unauthorized");
        expect(JSON.stringify(body)).not.toContain("Forbidden");
      } finally {
        consoleError.mockRestore();
      }
    },
  );
});
