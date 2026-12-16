import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../../../../../packages/api/src/admin/contribution-operations/route";
import { z } from "zod";

const state = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  getAdminClient: vi.fn(),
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
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    createRequestSessionClient: async () => failingSessionClient(),
    requestCarriesSupabaseSession: () => true,
  }),
);

vi.mock("@asym/lib/monitoring/sentry", () => ({
  captureError: vi.fn(),
}));

vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/store",
  () => ({
    loadContributionDetailFromSupabase: vi.fn(async () => ({
      id: "00000000-0000-4000-8000-0000000000cc",
      tenantId: "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a",
      revision: "rev-1",
      shared: {
        donationId: "00000000-0000-4000-8000-0000000000cc",
        receiptStatus: "pending",
        paymentStatus: "completed",
        crmPostStatus: null,
        amountCents: 10_000,
        refundedAmountCents: 0,
        currencyCode: "USD",
        giftDate: "2026-06-01",
        donorId: null,
        donorName: "Test Donor",
        designationSummary: {
          fundId: null,
          fundName: "General",
          missionaryId: null,
          missionaryName: null,
        },
      },
      donor: null,
      stagedGift: null,
      correctionRequests: [],
      actionAvailability: [],
      providerProof: null,
      crm: {
        parent: { status: null, twentyRecordId: null, lastError: null },
        designationRecords: [],
        failedScopes: [],
        adapterLimitation: null,
      },
    })),
    appendContributionOperationAuditEvent: vi.fn(),
    createContributionCorrectionRecord: vi.fn(),
  }),
);

vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/operations",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    loadCorrectionApprovalPolicy: vi.fn(async () => ({})),
  }),
);

const root = fileURLToPath(new URL("../../../../../", import.meta.url));
const TENANT = "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a";
const PROFILE = "00000000-0000-4000-8000-0000000000aa";
const CONTRIBUTION = "00000000-0000-4000-8000-0000000000cc";

function tenantAdminAuthContext() {
  return {
    isAuthenticated: true,
    userId: "user-admin",
    email: "admin@example.test",
    tenantId: TENANT,
    role: "admin" as const,
    profileId: PROFILE,
    memberships: [
      {
        tenantId: TENANT,
        role: "staff" as const,
        staffRole: "finance" as const,
        isActive: true,
        isTenantAdmin: true,
      },
    ],
    assignment: {
      assignmentId: "00000000-0000-4000-8000-0000000000b1",
      userId: "user-admin",
      tenantId: TENANT,
      revision: "r1",
      membershipRole: "staff" as const,
      staffRole: "finance" as const,
      isTenantAdmin: true,
    },
    assignmentDenial: null,
  };
}

function failingSessionClient() {
  const failed = async () => ({ data: null, error: state.tenantError });
  const query: Record<string, unknown> = {};

  for (const method of ["select", "eq", "in", "is", "order", "limit"]) {
    query[method] = () => query;
  }

  query.maybeSingle = failed;
  query.single = failed;

  return { from: () => query, rpc: failed };
}

function makeSupabaseAdmin() {
  return {
    from: (table: string) => {
      if (table !== "tenants") {
        throw new Error(`unexpected table ${table}`);
      }

      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: null,
              error: state.tenantError,
            }),
          }),
        }),
      };
    },
  };
}

beforeEach(() => {
  state.tenantError = null;
  state.getAuthContext.mockReset();
  state.getAuthContext.mockResolvedValue(tenantAdminAuthContext());
  state.getAdminClient.mockReset();
  state.getAdminClient.mockReturnValue({
    client: makeSupabaseAdmin(),
    error: null,
  });
});

describe("AL-2681 #2857 item 77: contribution operations route returns 500 Internal error regardless of tenant Stripe lookup error text", () => {
  it("mounts GET /api/admin/contribution-operations/[contributionId] from the contribution-operations route", () => {
    expect(
      readFileSync(
        `${root}apps/admin/app/api/admin/contribution-operations/[contributionId]/route.ts`,
        "utf-8",
      ).trim(),
    ).toBe(
      'export { GET } from "@asym/api/admin/contribution-operations/route";',
    );
  });

  it.each([
    "Unauthorized: upstream key vault rejected credentials",
    "Forbidden: tenants policy refused lookup",
  ])(
    "GET /api/admin/contribution-operations/[contributionId] answers 500 Internal error when a read on the caller's session fails with %s",
    async (lookupMessage) => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      try {
        state.tenantError = { message: lookupMessage };

        const response = await GET(
          new NextRequest(
            `https://admin.example.test/api/admin/contribution-operations/${CONTRIBUTION}`,
            { method: "GET" },
          ),
          { params: Promise.resolve({ contributionId: CONTRIBUTION }) },
        );

        const body = z.looseObject({}).parse(await response.json());

        expect(response.status).toBe(500);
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
