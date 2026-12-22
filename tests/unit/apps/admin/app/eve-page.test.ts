import { createAuthRequests } from "../../../auth/next-auth-request";
import {
  AuthRetryableFetchError,
  AuthSessionMissingError,
} from "@supabase/supabase-js";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import {
  assert,
  aroundEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import PageClient from "../../../../../apps/admin/app/(app)/settings/eve/page-client";
import Page from "../../../../../apps/admin/app/(app)/settings/eve/page";
import type {
  AuthenticatedContext,
  requestScopeOf,
  getAuthContext,
} from "@asym/auth/context";
import type { OperatorSessionClient } from "@asym/auth/operator-mfa";
import { renderEvePage } from "../../../../../apps/admin/app/(app)/settings/eve/render-page";

const mocks = {
  getAuthContext: vi.fn<typeof getAuthContext>(),
  createClient:
    vi.fn<
      (
        scope: ReturnType<typeof requestScopeOf>,
      ) => Promise<OperatorSessionClient>
    >(),
  rpc: vi.fn<OperatorSessionClient["rpc"]>(),
};

const EvePage = () => renderEvePage(mocks.getAuthContext, mocks.createClient);

const TENANT_ID = "00000000-0000-0000-0000-000000000001";
const TENANT_PREFIX = `/${TENANT_ID}`;
const ASSIGNMENT_ID = "00000000-0000-4000-8000-000000000020";
const USER_ID = "00000000-0000-4000-8000-000000000002";

const requests = createAuthRequests();
const failures: unknown[] = [];

aroundEach(async (run) => {
  const request = new Request("https://admin.test/settings/eve", {
    headers: { "x-asym-address-prefix": TENANT_PREFIX },
  });

  const unexpected = vi
    .fn<typeof fetch>()
    .mockRejectedValue(new Error("Unexpected Eve request"));

  vi.stubGlobal("fetch", unexpected);

  try {
    await requests.inRequest(request, async () => {
      await run();

      return new Response(null);
    });
    await requests.settle();
    assert.deepEqual(unexpected.mock.calls, []);
    const errors = failures.splice(0);
    assert.deepEqual(errors, [], errors.join(" "));
  } finally {
    vi.unstubAllGlobals();
  }
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  mocks.createClient.mockResolvedValue({
    auth: {
      getUser: async () => ({
        data: { user: { id: tenantAdministrator.userId } },
        error: null,
      }),
    },
    rpc: mocks.rpc,
  });
});

function staffContext(isTenantAdmin: boolean): AuthenticatedContext {
  const assignment = {
    assignmentId: ASSIGNMENT_ID,
    tenantId: TENANT_ID,
    userId: USER_ID,
    membershipRole: "staff",
    staffRole: "development",
    revision: "2026-05-26T00:00:00.000Z",
    isTenantAdmin,
  } satisfies AuthenticatedContext["assignment"];

  return {
    isAuthenticated: true,
    userId: USER_ID,
    email: "staff@example.test",
    profileId: "00000000-0000-4000-8000-000000000003",
    role: isTenantAdmin ? "admin" : "staff",
    tenantId: TENANT_ID,
    assignment,
    memberships: [
      {
        tenantId: TENANT_ID,
        role: assignment.membershipRole,
        staffRole: assignment.staffRole,
        isTenantAdmin,
        isActive: true,
      },
    ],
  };
}

const tenantAdministrator = staffContext(true);

function verifiedOperator(context: Awaited<ReturnType<typeof getAuthContext>>) {
  mocks.getAuthContext.mockResolvedValue(context);
  mocks.rpc.mockResolvedValue({ data: { operator_id: USER_ID }, error: null });
}

function expectScopedOperatorRead() {
  expect(mocks.createClient).toHaveBeenCalledExactlyOnceWith({
    tenantId: TENANT_ID,
    assignmentId: ASSIGNMENT_ID,
  });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith(
    "platform_operator_session",
  );
}

async function openDefaultPage(isTenantAdmin: boolean) {
  const user = { id: USER_ID, email: "staff@example.test" };

  const session = Buffer.from(
    JSON.stringify({
      access_token: "eve-test-access",
      refresh_token: "eve-test-refresh",
      expires_at: 4_102_444_800,
      user,
    }),
  ).toString("base64url");

  const request = new Request("https://admin.test/settings/eve", {
    headers: {
      host: "admin.test",
      cookie: `__Host-sb-127-auth-token=base64-${session}`,
      "x-asym-role-class": "staff",
      "x-asym-tenant": TENANT_ID,
      "x-asym-address-prefix": TENANT_PREFIX,
    },
  });

  const local = {
    id: ASSIGNMENT_ID,
    user_id: USER_ID,
    tenant_id: TENANT_ID,
    role: "staff",
    staff_role: "development",
    updated_at: "2026-05-26T00:00:00.000Z",
    is_tenant_admin: isTenantAdmin,
  };

  const scopes: { tenantId: string | null; assignmentId: string | null }[] = [];
  const origin = "http://127.0.0.1:54321";

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const call = new Request(input, init);
        const endpoint = `${call.method} ${call.url}`;

        if (call.headers.get("authorization") !== "Bearer eve-test-access") {
          throw new Error("Expected the Eve caller session");
        }

        switch (endpoint) {
          case `GET ${origin}/auth/v1/user`: {
            return Response.json(user);
          }

          case `GET ${origin}/rest/v1/profiles?select=id&user_id=eq.${USER_ID}`: {
            return Response.json({ id: tenantAdministrator.profileId });
          }

          case `POST ${origin}/rest/v1/rpc/current_user_assignments`: {
            return Response.json([
              {
                ...local,
                id: "00000000-0000-4000-8000-000000000021",
                tenant_id: "00000000-0000-0000-0000-000000000099",
                is_tenant_admin: true,
              },
              local,
            ]);
          }

          case `POST ${origin}/rest/v1/rpc/platform_operator_session`: {
            scopes.push({
              tenantId: call.headers.get("x-asym-tenant"),
              assignmentId: call.headers.get("x-asym-assignment"),
            });

            return Response.json({ operator_id: USER_ID });
          }

          default: {
            throw new Error(`Unexpected Eve request: ${endpoint}`);
          }
        }
      } catch (error) {
        failures.push(error);
        throw error;
      }
    },
  );

  let outcome: unknown;

  await requests.inRequest(request, async () => {
    outcome = await Page().catch((error: unknown) => error);

    return new Response(null);
  });

  expect(scopes).toEqual([
    { tenantId: TENANT_ID, assignmentId: ASSIGNMENT_ID },
  ]);

  return outcome;
}

describe("Eve operations page gate", () => {
  it("redirects a signed-out visitor to /login with the tenant /settings/eve next target", async () => {
    mocks.getAuthContext.mockResolvedValue({
      isAuthenticated: false,
      userId: null,
      email: null,
      profileId: null,
      role: null,
      tenantId: null,
      memberships: [],
    });

    const outcome: unknown = await EvePage().catch((error: unknown) => error);

    if (!isRedirectError(outcome)) {
      throw new Error("Expected a login redirect", { cause: outcome });
    }

    expect(mocks.createClient).not.toHaveBeenCalled();
    const target = getURLFromRedirectError(outcome);

    const next = new URL(target, "https://admin.invalid").searchParams.get(
      "next",
    );

    expect(next).toBe(`${TENANT_PREFIX}/settings/eve`);
    expect(next).not.toBe(`${TENANT_PREFIX}/admin/eve`);
    expect(target).toBe(
      `/login?next=${encodeURIComponent(`${TENANT_PREFIX}/settings/eve`)}`,
    );
  });

  it("redirects a signed-in non-admin visitor to /no-access", async () => {
    verifiedOperator(staffContext(false));

    await expect(EvePage()).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
    expectScopedOperatorRead();
  });

  it.each(["donor", "missionary"] as const)(
    "AL-2910: sends a %s of the organization to /no-access, even one the database confirms as an operator",
    async (role) => {
      const local = staffContext(false);

      verifiedOperator({
        ...local,
        role,
        assignment: {
          assignmentId: ASSIGNMENT_ID,
          tenantId: TENANT_ID,
          userId: USER_ID,
          membershipRole: role,
          staffRole: null,
          revision: "2026-05-26T00:00:00.000Z",
          isTenantAdmin: false,
        },
        memberships: [
          {
            tenantId: TENANT_ID,
            role,
            staffRole: null,
            isTenantAdmin: false,
            isActive: true,
          },
        ],
      });

      await expect(EvePage()).rejects.toMatchObject({
        digest: "NEXT_REDIRECT;replace;/no-access;307;",
      });
      expectScopedOperatorRead();
    },
  );

  it("AL-2910: sends an operator with no assignment to /no-access", async () => {
    verifiedOperator({
      isAuthenticated: true,
      userId: USER_ID,
      email: "staff@example.test",
      profileId: "00000000-0000-4000-8000-000000000003",
      role: null,
      tenantId: null,
      memberships: [],
    });

    await expect(EvePage()).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
  });

  it("refuses a verified operator who administers only another tenant", async () => {
    const local = staffContext(false);
    verifiedOperator({
      ...local,
      memberships: [
        ...local.memberships,
        {
          tenantId: "00000000-0000-0000-0000-000000000099",
          role: "staff",
          staffRole: "development",
          isTenantAdmin: true,
          isActive: true,
        },
      ],
    });

    await expect(EvePage()).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
    expectScopedOperatorRead();
  });

  it("opens the default page with the selected administrator assignment", async () => {
    await expect(openDefaultPage(true)).resolves.toMatchObject({
      type: PageClient,
    });
  });

  it("refuses an operator whose only administrator assignment belongs to a different tenant on the default page", async () => {
    await expect(openDefaultPage(false)).resolves.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
  });

  it("uses the request tenant for a signed-out visitor on the default page", async () => {
    await expect(Page()).rejects.toMatchObject({
      digest: `NEXT_REDIRECT;replace;/login?next=${encodeURIComponent(`${TENANT_PREFIX}/settings/eve`)};307;`,
    });
  });

  it("redirects a tenant administrator without a verified operator session to /no-access", async () => {
    mocks.getAuthContext.mockResolvedValue(tenantAdministrator);

    await expect(EvePage()).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
    expectScopedOperatorRead();
  });

  it("opens the page for a tenant administrator the database confirms as an operator", async () => {
    verifiedOperator(tenantAdministrator);

    const page = await EvePage();
    expect(page).toBeTruthy();
    expect(page.type).toBe(PageClient);
    expect(isRedirectError(page)).toBe(false);
    expectScopedOperatorRead();
  });

  it.each([
    [
      "answers a connection failure",
      () =>
        Promise.resolve({
          data: null,
          error: { code: "08006", message: "connection failure" },
        }),
    ],
    ["throws", () => Promise.reject(new Error("fetch failed"))],
  ])(
    "neither opens Eve nor sends an operator to /no-access when the operator check %s",
    async (_label, answer) => {
      mocks.getAuthContext.mockResolvedValue(tenantAdministrator);
      mocks.createClient.mockResolvedValue({
        auth: {
          getUser: async () => ({
            data: { user: { id: tenantAdministrator.userId } },
            error: null,
          }),
        },
        rpc: vi.fn(answer),
      });

      const outcome = await EvePage().catch((error: unknown) => error);

      expect(outcome).toBeInstanceOf(Error);
      expect(isRedirectError(outcome)).toBe(false);
      expect(outcome).not.toHaveProperty("digest");
    },
  );

  it("neither opens Eve nor sends an operator to /no-access when the user lookup cannot answer", async () => {
    mocks.getAuthContext.mockResolvedValue(tenantAdministrator);
    const rpc = vi.fn();
    mocks.createClient.mockResolvedValue({
      auth: {
        getUser: async () => ({
          data: { user: null },
          error: new AuthRetryableFetchError("fetch failed", 0),
        }),
      },
      rpc,
    });

    const outcome = await EvePage().catch((error: unknown) => error);

    expect(outcome).toBeInstanceOf(Error);
    expect(isRedirectError(outcome)).toBe(false);
    expect(outcome).not.toHaveProperty("digest");

    expect(rpc).not.toHaveBeenCalled();
  });

  it("still sends a tenant administrator with no session to /no-access", async () => {
    mocks.getAuthContext.mockResolvedValue(tenantAdministrator);
    mocks.createClient.mockResolvedValue({
      auth: {
        getUser: async () => ({
          data: { user: null },
          error: new AuthSessionMissingError(),
        }),
      },
      rpc: vi.fn(),
    });

    await expect(EvePage()).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
  });

  it("still sends a tenant administrator the database refuses (42501) to /no-access", async () => {
    mocks.getAuthContext.mockResolvedValue(tenantAdministrator);
    mocks.createClient.mockResolvedValue({
      auth: {
        getUser: async () => ({
          data: { user: { id: tenantAdministrator.userId } },
          error: null,
        }),
      },
      rpc: vi.fn(async () => ({
        data: null,
        error: { code: "42501", message: "permission denied" },
      })),
    });

    await expect(EvePage()).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
  });
});
