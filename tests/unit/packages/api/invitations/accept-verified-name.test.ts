import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POST } from "../../../../../packages/api/src/invitations/accept";

const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const USER = "00000000-0000-4000-8000-0000000000b2";

let answer: ReturnType<typeof accepted>;
const tenants: (string | null)[] = [];
const rejected: unknown[] = [];
const calls: string[] = [];

function accepted(tenantId: string) {
  return {
    data: {
      invitation_id: "00000000-0000-4000-8000-0000000000c2",
      tenant_id: tenantId,
      membership_id: "00000000-0000-4000-8000-0000000000d2",
      user_id: USER,
      role: "staff",
      staff_role: "finance",
      is_tenant_admin: false,
      revived: false,
      accepted_at: "2026-11-26T09:00:00.000Z",
    },
    error: null,
  };
}

function accept(headers: Record<string, string> = {}) {
  return POST(
    new NextRequest("http://localhost:25361/admin/api/invitations/accept", {
      method: "POST",
      headers: {
        authorization: "Bearer invite-user",
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify({
        selector: "a".repeat(32),
        verifier: "b".repeat(43),
      }),
    }),
  );
}

beforeEach(() => {
  answer = accepted(TA);
  tenants.length = 0;
  calls.length = 0;
  rejected.length = 0;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);
        const url = new URL(request.url);
        calls.push(url.pathname);

        if (
          url.origin !== "http://127.0.0.1:54321" ||
          request.headers.get("authorization") !== "Bearer invite-user"
        ) {
          throw new Error("Expected an invitation request on the user session");
        }

        if (url.pathname === "/auth/v1/user" && request.method === "GET") {
          return Response.json({ id: USER });
        }

        if (
          url.pathname !== "/rest/v1/rpc/accept_membership_invitation" ||
          request.method !== "POST"
        ) {
          throw new Error(`Unexpected invitation request ${request.url}`);
        }

        tenants.push(request.headers.get("x-asym-tenant"));

        return Response.json(answer.data);
      } catch (error) {
        rejected.push(error);
        throw error;
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  assert.deepEqual(rejected, []);
});

describe("on: an accepted invitation lands on the name's address", () => {
  beforeEach(() => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  });

  it.each([
    ["absent", {}],
    ["invalid", { "x-asym-name-tenant": "not-a-uuid" }],
  ] as const)(
    "refuses a name state that is %s with 403 INVITATION_INVALID, before the database",
    async (_label, headers) => {
      const response = await accept(headers);
      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
      await expect(response.json()).resolves.toEqual({
        error: "Invitation is invalid or no longer available",
        code: "INVITATION_INVALID",
      });
      expect(tenants).toEqual([]);
      expect(calls).toEqual(["/auth/v1/user"]);
    },
  );

  it("sends an invitation of the name's organization to /", async () => {
    const response = await accept({ "x-asym-name-tenant": TA });
    expect(response.status).toBe(200);
    expect(tenants).toEqual([TA]);
    await expect(response.json()).resolves.toMatchObject({
      tenant_id: TA,
      redirectPath: "/",
    });
  });

  it("names the name's organization to the database as x-asym-tenant, so the command refuses another organization's invitation before it writes (N4 1b, issue 2877 item 1)", async () => {
    await accept({ "x-asym-name-tenant": TA });
    expect(tenants).toEqual([TA]);
  });

  it("sends an invitation of another organization to /no-access", async () => {
    answer = accepted(TB);
    const response = await accept({ "x-asym-name-tenant": TA });
    expect(response.status).toBe(200);
    expect(tenants).toEqual([TA]);
    await expect(response.json()).resolves.toMatchObject({
      tenant_id: TB,
      redirectPath: "/no-access",
    });
  });
});

describe.each([
  ["unset", undefined],
  ["0", "0"],
] as const)("off (switch %s): today's address (guard)", (_label, value) => {
  it("answers /<tenant>, whatever name header a client sends", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
    vi.stubEnv("CORE_APP_BASE_PATH", "");

    const cases: Record<string, string>[] = [{}, { "x-asym-name-tenant": TB }];

    for (const headers of cases) {
      const response = await accept(headers);
      await expect(response.json()).resolves.toMatchObject({
        redirectPath: `/${TA}`,
      });
    }

    expect(tenants).toEqual([null, null]);
  });
});
