import type { Database } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../../../../../packages/api/src/admin/crm/notes";

const { getAuthContextMock, createRequestSessionClientMock, rpcMock } =
  vi.hoisted(() => ({
    getAuthContextMock: vi.fn(),
    createRequestSessionClientMock: vi.fn(),
    rpcMock:
      vi.fn<
        (
          name: "create_crm_note",
          args: Database["public"]["Functions"]["create_crm_note"]["Args"],
        ) => Promise<{ data: unknown; error: null }>
      >(),
  }));

vi.mock("@asym/auth/context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@asym/auth/context")>();

  return {
    ...actual,
    getAuthContext: getAuthContextMock,
  };
});

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../../packages/api/src/shared/request-session-client")
      >();

    return {
      ...actual,
      createRequestSessionClient: createRequestSessionClientMock,
      requestCarriesSupabaseSession: () => true,
    };
  },
);

vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
}));

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const ASSIGNMENT_ID = "33333333-3333-4333-8333-333333333333";
const NOTE_ID = "44444444-4444-4444-8444-444444444444";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function makePostRequest(headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/admin/crm/notes", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify({
      title: "Visit notes",
      body: "Family is doing well.",
    }),
  });
}

describe("POST /api/admin/crm/notes idempotency key validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAuthContextMock.mockResolvedValue({
      userId: USER_ID,
      profileId: USER_ID,
      email: "staff@example.test",
      tenantId: TENANT_ID,
      role: "staff",
      memberships: [
        {
          tenantId: TENANT_ID,
          role: "staff",
          staffRole: "development",
          isActive: true,
          isTenantAdmin: false,
        },
      ],
      assignment: {
        assignmentId: ASSIGNMENT_ID,
        tenantId: TENANT_ID,
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: false,
      },
      assignmentDenial: null,
      isAuthenticated: true,
    });
    rpcMock.mockResolvedValue({
      data: {
        commandLogId: "log-1",
        duplicate: false,
        note: {
          id: NOTE_ID,
          tenant_id: TENANT_ID,
          title: "Visit notes",
          body: "Family is doing well.",
          visibility: "standard",
          author_name: "Mission Control",
          created_at: "2026-11-23T00:00:00.000Z",
          updated_at: "2026-11-23T00:00:00.000Z",
        },
      },
      error: null,
    });
    createRequestSessionClientMock.mockResolvedValue({
      rpc: rpcMock,
    });
  });

  it.each([
    ["empty string", ""],
    ["whitespace only", "   "],
    ["non-UUID token", "not-a-uuid"],
  ])(
    "returns 400 without calling create_crm_note when Idempotency-Key is %s",
    async (_label, value) => {
      const response = await POST(
        makePostRequest({ "Idempotency-Key": value }),
      );

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: "Idempotency-Key must be a UUID.",
      });
      expect(rpcMock).not.toHaveBeenCalled();
    },
  );

  it("mints a UUID when Idempotency-Key header is omitted", async () => {
    const response = await POST(makePostRequest());

    expect(response.status).toBe(201);
    expect(rpcMock).toHaveBeenCalledOnce();
    expect(rpcMock.mock.calls[0]?.[1].p_idempotency_key).toMatch(UUID);
  });

  it("accepts and lowercases a valid UUID Idempotency-Key", async () => {
    const upper = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
    const response = await POST(makePostRequest({ "Idempotency-Key": upper }));

    expect(response.status).toBe(201);
    expect(rpcMock).toHaveBeenCalledWith(
      "create_crm_note",
      expect.objectContaining({
        p_idempotency_key: upper.toLowerCase(),
      }),
    );
  });
});
