import { z } from "zod";
import {
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../../../../../packages/api/src/admin/crm/notes";

const noteArgs = z.object({
  p_body: z.string(),
  p_idempotency_key: z.string(),
  p_linked_record_id: z.string().nullable(),
  p_linked_record_label: z.string().nullable(),
  p_linked_record_type: z.string().nullable(),
  p_request_id: z.string().nullable(),
  p_tenant_id: z.string(),
  p_title: z.string(),
  p_visibility: z.string(),
});

const rpcMock =
  vi.fn<
    (
      name: string,
      args: z.infer<typeof noteArgs>,
    ) => Promise<{ data: unknown; error: null }>
  >();

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: A successful CRM note invokes Next cache invalidation. Supply the missing cache boundary so UUID creation and normalization exercise the success path without manufacturing revalidation errors.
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
      authorization: "Bearer crm-fixture",
      "x-asym-role-class": "staff",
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
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname, searchParams } = postgrestRequestUrl(input);

        if (
          new Headers(init?.headers).get("authorization") !==
          "Bearer crm-fixture"
        ) {
          throw new Error("Missing CRM session");
        }

        if (pathname === "/auth/v1/user") {
          return Response.json({ id: USER_ID, email: "staff@example.test" });
        }

        if (
          pathname === "/rest/v1/profiles" &&
          searchParams.get("user_id") === `eq.${USER_ID}`
        ) {
          return Response.json({ id: USER_ID });
        }

        if (pathname === "/rest/v1/rpc/current_user_assignments") {
          return Response.json([
            {
              id: ASSIGNMENT_ID,
              user_id: USER_ID,
              tenant_id: TENANT_ID,
              role: "staff",
              staff_role: "development",
              is_tenant_admin: false,
              updated_at: "2026-11-23T00:00:00.000Z",
            },
          ]);
        }

        if (pathname !== "/rest/v1/rpc/create_crm_note") {
          throw new Error(`Unexpected CRM request: ${pathname}`);
        }

        const args = await parsePostgrestJsonBody(init, noteArgs);

        const result = await rpcMock(
          pathname.slice("/rest/v1/rpc/".length),
          args,
        );

        return Response.json(result.data);
      },
    );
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
  });

  afterEach(() => {
    vi.unstubAllGlobals();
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
