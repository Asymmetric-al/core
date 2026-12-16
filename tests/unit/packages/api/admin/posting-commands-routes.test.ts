import { z } from "zod";
import {
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  approvePOST,
  autoPostingPATCH,
  relinkPOST,
  reviewPOST,
} from "../../../../../packages/api/src/admin/contributions/posting-commands";
import { PATCH as taxIdPATCH } from "../../../../../packages/api/src/admin/payment-accounts/tax-id";

import type * as AuthModule from "../../../../../packages/auth/context";
import type { AuthContext } from "../../../../../packages/auth/context";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const OTHER_TENANT = "00000000-0000-4000-8000-0000000000b2";
const ENTITY = "00000000-0000-4000-8000-00000000e001";
const GIFT = "00000000-0000-4000-8000-00000000g001".replace("g", "c");
const DONOR = "00000000-0000-4000-8000-00000000d001";
const FUND = "00000000-0000-4000-8000-00000000f001";
const IDEM = "00000000-0000-4000-8000-00000000a999";

const h = vi.hoisted(() => ({
  auth: vi.fn(),

  serviceKeyUsed: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: h.auth,
}));

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "posting-fixture");
});

afterAll(() => vi.unstubAllEnvs());

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Posting commands must use the caller token. The SDK trap records service-client property access even if a handler catches the refusal.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () =>
    new Proxy(
      {},
      {
        get: (_target, key) => {
          h.serviceKeyUsed(String(key));
          throw new Error(`service-key client used: ${String(key)}`);
        },
      },
    ),
}));

function makeAuth(
  staffRole: "finance" | "development",
  isTenantAdmin = false,
): AuthContext {
  return {
    userId: "00000000-0000-4000-9000-000000000001",
    email: "staff@example.org",
    tenantId: TENANT,
    role: isTenantAdmin ? "admin" : "staff",
    memberships: [
      {
        tenantId: TENANT,
        role: "staff",
        staffRole,
        isActive: true,
        isTenantAdmin,
      },
    ],
    assignment: {
      assignmentId: "00000000-0000-4000-8000-00000000a0a1",
      userId: "00000000-0000-4000-9000-000000000001",
      tenantId: TENANT,
      revision: "1",
      membershipRole: "staff",
      staffRole,
      isTenantAdmin,
    },
    assignmentDenial: null,
    profileId: "00000000-0000-4000-8000-000000000001",
    isAuthenticated: true,
  };
}

function makeReq(method: "POST" | "PATCH", path: string, body: unknown) {
  return new NextRequest(`https://admin.example.test${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: "Bearer caller-token",
      "x-asym-tenant": OTHER_TENANT,
    },
    body: JSON.stringify(body),
  });
}

describe("WP8b PR 2a caller-token posting command routes", () => {
  const rpc =
    vi.fn<
      (
        name: string,
        args: unknown,
      ) => Promise<{ data: unknown; error: unknown }>
    >();

  const transportErrors: unknown[] = [];

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        try {
          const url = postgrestRequestUrl(input);
          const token = new Headers(init?.headers).get("authorization");

          if (
            url.origin !== "http://127.0.0.1:54321" ||
            init?.method !== "POST" ||
            !url.pathname.startsWith("/rest/v1/rpc/") ||
            token !== "Bearer caller-token"
          ) {
            throw new Error("Unexpected external fetch in route unit test");
          }

          const name = url.pathname.slice("/rest/v1/rpc/".length);

          const args = await parsePostgrestJsonBody(
            init,
            z.record(z.string(), z.json()),
          );

          if (name === "check_staff_session") {
            if (args.p_tenant_id !== TENANT) {
              throw new Error("Unexpected session tenant");
            }

            return Response.json({
              state: "active",
              user_id: "00000000-0000-4000-9000-000000000001",
              session_id: "session",
              proof: "password",
            });
          }

          if (
            ![
              "review_staged_gift_allocations",
              "relink_staged_gift_donor",
              "approve_and_post_staged_gift",
              "set_auto_posting_enabled",
              "set_legal_entity_tax_id",
            ].includes(name) ||
            args.p_tenant_id !== TENANT
          ) {
            throw new Error(`Unexpected posting RPC or tenant: ${name}`);
          }

          const result = await rpc(name, args);

          return result.error === null
            ? Response.json(result.data)
            : Response.json(result.error, { status: 400 });
        } catch (error) {
          transportErrors.push(error);
          throw error;
        }
      },
    );
    rpc.mockReset();
    h.auth.mockReset();

    h.serviceKeyUsed.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();

    if (h.serviceKeyUsed.mock.calls.length > 0) {
      throw new Error("Posting touched the service-key client");
    }

    if (transportErrors.length > 0) {
      throw new AggregateError(
        transportErrors.splice(0),
        "Unexpected posting transport",
      );
    }
  });

  it("PATCH /api/admin/payment-accounts/tax-id enforces payments.manage_account, uses auth.tenantId, and calls set_legal_entity_tax_id on caller token", async () => {
    h.auth.mockResolvedValue(makeAuth("development", false));

    const denied = await taxIdPATCH(
      makeReq("PATCH", "/api/admin/payment-accounts/tax-id", {
        legalEntityId: ENTITY,
        taxId: "12-3456789",
        reason: "Verified IRS determination letter",
      }),
    );

    expect(denied.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();

    h.auth.mockResolvedValue(makeAuth("finance", true));
    rpc.mockResolvedValue({
      data: {
        tenant_id: TENANT,
        legal_entity_id: ENTITY,
        country_code: "US",
        has_tax_id: true,
        changed: true,
      },
      error: null,
    });

    const ok = await taxIdPATCH(
      makeReq("PATCH", "/api/admin/payment-accounts/tax-id", {
        legalEntityId: ENTITY,
        taxId: "12-3456789",
        reason: "Verified IRS determination letter",
      }),
    );

    expect(ok.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("set_legal_entity_tax_id", {
      p_tenant_id: TENANT,
      p_legal_entity_id: ENTITY,
      p_tax_id: "12-3456789",
      p_reason: "Verified IRS determination letter",
    });
    expect(h.serviceKeyUsed).not.toHaveBeenCalled();
  });

  it("POST review, relink, approve and PATCH auto-posting enforce capabilities, bind auth.tenantId, and map SQLSTATEs without touching service_role", async () => {
    h.auth.mockResolvedValue(makeAuth("development", false));

    for (const call of [
      () =>
        reviewPOST(
          makeReq("POST", "/api/admin/contributions/review", {
            stagedGiftId: GIFT,
            allocations: [{ fund_id: FUND, amount: 5000 }],
            expectedUpdatedAt: "2026-11-30T10:00:00.000Z",
            reason: "Reviewing split",
          }),
        ),
      () =>
        relinkPOST(
          makeReq("POST", "/api/admin/contributions/relink", {
            stagedGiftId: GIFT,
            donorId: DONOR,
            expectedUpdatedAt: "2026-11-30T10:00:00.000Z",
            reason: "Relinking donor",
          }),
        ),
      () =>
        approvePOST(
          makeReq("POST", "/api/admin/contributions/approve", {
            stagedGiftId: GIFT,
            expectedUpdatedAt: "2026-11-30T10:00:00.000Z",
            idempotencyKey: IDEM,
            reason: "Approving gift",
          }),
        ),
      () =>
        autoPostingPATCH(
          makeReq("PATCH", "/api/admin/contributions/auto-posting", {
            enabled: true,
            reason: "Turning on auto-posting",
          }),
        ),
    ]) {
      const res = await call();
      expect(res.status).toBe(403);
    }

    expect(rpc).not.toHaveBeenCalled();

    h.auth.mockResolvedValue(makeAuth("finance", true));
    rpc.mockResolvedValueOnce({ data: { staged_gift_id: GIFT }, error: null });

    const revOk = await reviewPOST(
      makeReq("POST", "/api/admin/contributions/review", {
        stagedGiftId: GIFT,
        allocations: [{ fund_id: FUND, amount: 5000 }],
        expectedUpdatedAt: "2026-11-30T10:00:00.000Z",
        reason: "Reviewing split",
      }),
    );

    expect(revOk.status).toBe(200);
    expect(rpc).toHaveBeenLastCalledWith("review_staged_gift_allocations", {
      p_tenant_id: TENANT,
      p_staged_gift_id: GIFT,
      p_allocations: [{ fund_id: FUND, amount: 5000 }],
      p_expected_updated_at: "2026-11-30T10:00:00.000Z",
      p_reason: "Reviewing split",
    });

    rpc.mockResolvedValueOnce({ data: { staged_gift_id: GIFT }, error: null });

    const relinkOk = await relinkPOST(
      makeReq("POST", "/api/admin/contributions/relink", {
        stagedGiftId: GIFT,
        donorId: DONOR,
        expectedUpdatedAt: "2026-11-30T10:00:00.000Z",
        reason: "Relinking donor",
      }),
    );

    expect(relinkOk.status).toBe(200);
    expect(rpc).toHaveBeenLastCalledWith("relink_staged_gift_donor", {
      p_tenant_id: TENANT,
      p_staged_gift_id: GIFT,
      p_donor_id: DONOR,
      p_expected_updated_at: "2026-11-30T10:00:00.000Z",
      p_reason: "Relinking donor",
    });

    rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "40001", message: "staged_gift_stale_revision" },
    });

    const stale = await approvePOST(
      makeReq("POST", "/api/admin/contributions/approve", {
        stagedGiftId: GIFT,
        expectedUpdatedAt: "2026-11-30T10:00:00.000Z",
        idempotencyKey: IDEM,
        reason: "Approving gift",
      }),
    );

    expect(stale.status).toBe(409);

    rpc.mockResolvedValueOnce({
      data: { auto_posting_enabled: true, auto_posting_version: 2 },
      error: null,
    });

    const autoOk = await autoPostingPATCH(
      makeReq("PATCH", "/api/admin/contributions/auto-posting", {
        enabled: true,
        reason: "Turning on auto-posting",
      }),
    );

    expect(autoOk.status).toBe(200);
    expect(rpc).toHaveBeenLastCalledWith("set_auto_posting_enabled", {
      p_tenant_id: TENANT,
      p_enabled: true,
      p_reason: "Turning on auto-posting",
    });
    expect(h.serviceKeyUsed).not.toHaveBeenCalled();
  });

  it("maps unparsable expectedUpdatedAt (SQLSTATE 22007) to 400 on review, relink and approve (R9b)", async () => {
    h.auth.mockResolvedValue(makeAuth("finance", false));

    for (const [call] of [
      [
        () =>
          reviewPOST(
            makeReq("POST", "/api/admin/contributions/review", {
              stagedGiftId: GIFT,
              allocations: [{ fund_id: FUND, amount: 5000 }],
              expectedUpdatedAt: "not-a-timestamp",
              reason: "Reviewing split",
            }),
          ),
      ],
      [
        () =>
          relinkPOST(
            makeReq("POST", "/api/admin/contributions/relink", {
              stagedGiftId: GIFT,
              donorId: DONOR,
              expectedUpdatedAt: "not-a-timestamp",
              reason: "Relinking donor",
            }),
          ),
      ],
      [
        () =>
          approvePOST(
            makeReq("POST", "/api/admin/contributions/approve", {
              stagedGiftId: GIFT,
              expectedUpdatedAt: "not-a-timestamp",
              idempotencyKey: IDEM,
              reason: "Approving gift",
            }),
          ),
      ],
    ] as const) {
      rpc.mockResolvedValueOnce({
        data: null,
        error: {
          code: "22007",
          message:
            'invalid input syntax for type timestamp with time zone: "not-a-timestamp"',
        },
      });
      const res = await call();
      expect(res.status).toBe(400);
    }
  });
});
