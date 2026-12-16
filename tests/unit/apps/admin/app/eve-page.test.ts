import {
  AuthRetryableFetchError,
  AuthSessionMissingError,
} from "@supabase/supabase-js";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as AuthContextModule from "@asym/auth/context";

import EvePage from "../../../../../apps/admin/app/(app)/settings/eve/page";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  createClient: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthContextModule>()),
  getAuthContext: mocks.getAuthContext,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The signed-out Eve redirect reads its tenant address from the inbound Next request, unavailable in Vitest.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-asym-address-prefix": TENANT_PREFIX }),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: mocks.createClient,
}));

const TENANT_PREFIX = "/00000000-0000-0000-0000-000000000001";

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

const TENANT_ID = "00000000-0000-0000-0000-000000000001";

const tenantAdministrator = {
  isAuthenticated: true,
  userId: "user-2",
  email: "admin@example.test",
  profileId: "profile-2",
  role: "staff",
  tenantId: TENANT_ID,
  memberships: [
    {
      tenantId: TENANT_ID,
      role: "staff",
      staffRole: "executive",
      isTenantAdmin: true,
      isActive: true,
    },
  ],
};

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
    mocks.getAuthContext.mockResolvedValue({
      isAuthenticated: true,
      userId: "user-1",
      email: "staff@example.test",
      profileId: "profile-1",
      role: "staff",
      tenantId: "00000000-0000-0000-0000-000000000001",
      memberships: [
        {
          tenantId: "00000000-0000-0000-0000-000000000001",
          role: "staff",
          staffRole: "development",
          isTenantAdmin: false,
          isActive: true,
        },
      ],
    });

    await expect(EvePage()).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
  });

  it("redirects a tenant administrator without a verified operator session to /no-access", async () => {
    mocks.getAuthContext.mockResolvedValue(tenantAdministrator);

    await expect(EvePage()).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith(
      "platform_operator_session",
    );
  });

  it("opens the page for a tenant administrator the database confirms as an operator", async () => {
    mocks.getAuthContext.mockResolvedValue(tenantAdministrator);
    mocks.rpc.mockResolvedValue({
      data: { operator_id: tenantAdministrator.userId },
      error: null,
    });

    const page = await EvePage();
    expect(page).toBeTruthy();
    expect(isRedirectError(page)).toBe(false);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith(
      "platform_operator_session",
    );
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
