import {
  AuthRetryableFetchError,
  AuthSessionMissingError,
} from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as AuthContextModule from "@asym/auth/context";
import type * as OperatorMfaModule from "@asym/auth/operator-mfa";
import EvePage from "../../../../../apps/admin/app/(app)/settings/eve/page";

class RedirectError extends Error {
  readonly target: string;
  constructor(target: string) {
    super(`REDIRECT:${target}`);
    this.name = "RedirectError";
    this.target = target;
  }
}

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  redirectInTenant: vi.fn(),
  tenantHref: vi.fn(),
  createClient: vi.fn(),
  confirmOperatorSession: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthContextModule>()),
  getAuthContext: mocks.getAuthContext,
}));

vi.mock("@asym/auth/tenant-server", () => ({
  redirectInTenant: mocks.redirectInTenant,
  tenantHref: mocks.tenantHref,
}));

vi.mock("@asym/auth/operator-mfa", () => ({
  confirmOperatorSession: mocks.confirmOperatorSession,
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: mocks.createClient,
}));

vi.mock("../../../../../apps/admin/app/(app)/settings/eve/page-client", () => ({
  default: () => null,
}));

const TENANT_PREFIX = "/00000000-0000-0000-0000-000000000001";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tenantHref.mockImplementation(
    async (path: string) => `${TENANT_PREFIX}${path}`,
  );
  mocks.redirectInTenant.mockImplementation(async (target: string) => {
    throw new RedirectError(target);
  });
  mocks.createClient.mockResolvedValue({ rpc: vi.fn() });
  mocks.confirmOperatorSession.mockResolvedValue(false);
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

    await expect(EvePage()).rejects.toThrow(RedirectError);
    expect(mocks.tenantHref).toHaveBeenCalledWith("/settings/eve");
    expect(mocks.tenantHref).not.toHaveBeenCalledWith("/admin/eve");
    expect(mocks.redirectInTenant).toHaveBeenCalledWith(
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

    await expect(EvePage()).rejects.toThrow(RedirectError);
    expect(mocks.redirectInTenant).toHaveBeenCalledWith("/no-access");
  });

  it("redirects a tenant administrator without a verified operator session to /no-access", async () => {
    mocks.getAuthContext.mockResolvedValue(tenantAdministrator);
    mocks.confirmOperatorSession.mockResolvedValue(false);

    await expect(EvePage()).rejects.toThrow(RedirectError);
    expect(mocks.confirmOperatorSession).toHaveBeenCalledOnce();
    expect(mocks.redirectInTenant).toHaveBeenCalledWith("/no-access");
  });

  it("opens the page for a tenant administrator the database confirms as an operator", async () => {
    mocks.getAuthContext.mockResolvedValue(tenantAdministrator);
    mocks.confirmOperatorSession.mockResolvedValue(true);

    await expect(EvePage()).resolves.toBeTruthy();
    expect(mocks.redirectInTenant).not.toHaveBeenCalled();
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
      const actual = await vi.importActual<typeof OperatorMfaModule>(
        "@asym/auth/operator-mfa",
      );

      mocks.confirmOperatorSession.mockImplementation(
        actual.confirmOperatorSession,
      );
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
      expect(outcome).not.toBeInstanceOf(RedirectError);
      expect(mocks.redirectInTenant).not.toHaveBeenCalled();
    },
  );

  it("neither opens Eve nor sends an operator to /no-access when the user lookup cannot answer", async () => {
    const actual = await vi.importActual<typeof OperatorMfaModule>(
      "@asym/auth/operator-mfa",
    );

    mocks.confirmOperatorSession.mockImplementation(
      actual.confirmOperatorSession,
    );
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
    expect(outcome).not.toBeInstanceOf(RedirectError);
    expect(mocks.redirectInTenant).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("still sends a tenant administrator with no session to /no-access", async () => {
    const actual = await vi.importActual<typeof OperatorMfaModule>(
      "@asym/auth/operator-mfa",
    );

    mocks.confirmOperatorSession.mockImplementation(
      actual.confirmOperatorSession,
    );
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

    await expect(EvePage()).rejects.toThrow(RedirectError);
    expect(mocks.redirectInTenant).toHaveBeenCalledWith("/no-access");
  });

  it("still sends a tenant administrator the database refuses (42501) to /no-access", async () => {
    const actual = await vi.importActual<typeof OperatorMfaModule>(
      "@asym/auth/operator-mfa",
    );

    mocks.confirmOperatorSession.mockImplementation(
      actual.confirmOperatorSession,
    );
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

    await expect(EvePage()).rejects.toThrow(RedirectError);
    expect(mocks.redirectInTenant).toHaveBeenCalledWith("/no-access");
  });
});
