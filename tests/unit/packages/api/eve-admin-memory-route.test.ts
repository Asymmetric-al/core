import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthenticatedContext } from "@asym/auth/context";

const getAdminClientMock = vi.fn();
const getAuthContextMock = vi.fn();
const requireRoleMock = vi.fn();
const createAuditLoggerMock = vi.fn();
const loadViewMock = vi.fn();
const createMemoryMock = vi.fn();
const updateMemoryMock = vi.fn();
const setAutoSaveMock = vi.fn();
const deleteMemoryMock = vi.fn();

const profileSingleMock =
  vi.fn<
    (
      ...args: unknown[]
    ) => Promise<{ data: object[] | null; error: { message: string } | null }>
  >();

const directoryEqMock = vi.fn();
const directoryLimitMock = vi.fn();
const operatorSessionMock = vi.fn();

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: getAdminClientMock,
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => createSupabaseAdmin(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: getAuthContextMock,
  requireAuth: vi.fn(),
  requireRole: requireRoleMock,
  // AL-2675: the gates that replaced requireRole, stubbed alike.
  requireCapability: requireRoleMock,
  requireTenantAdministrator: requireRoleMock,
  requireRoleClass: requireRoleMock,
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: createAuditLoggerMock,
}));

vi.mock("../../../../packages/api/src/eve/admin-memory/store", () => ({
  loadEveAdminMemoryAdminView: loadViewMock,
}));

vi.mock("../../../../packages/api/src/eve/admin-memory/control", () => ({
  createEveAdminMemory: createMemoryMock,
  updateEveAdminMemory: updateMemoryMock,
  setEveAdminMemoryAutoSave: setAutoSaveMock,
  deleteEveAdminMemory: deleteMemoryMock,
}));

const tenantId = "00000000-0000-4000-8000-000000000001";
const profileId = "00000000-0000-4000-8000-000000000002";
const entryId = "00000000-0000-4000-8000-000000000003";

const superAdminAuth = {
  userId: "user_1",
  email: "super-admin@example.com",
  tenantId,
  profileId,
  role: "super_admin",
  memberships: [],
  assignment: {
    assignmentId: "00000000-0000-4000-8000-000000000009",
    tenantId,
    userId: "user_1",
    membershipRole: "staff",
    staffRole: "development",
    isTenantAdmin: true,
    revision: "1",
  },
  isAuthenticated: true,
} satisfies AuthenticatedContext;

type RouteModule =
  typeof import("../../../../packages/api/src/eve/admin-memory/route");

type RouteCase = {
  invoke: (route: RouteModule) => Promise<Response>;
  mutationMock: ReturnType<typeof vi.fn> | null;
  name: string;
};

function request(method: string, body?: unknown): NextRequest {
  const headers = new Headers({ cookie: "__Host-sb-127-auth-token=session" });

  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }

  return new NextRequest("https://admin.example.test/api/admin/eve/memory", {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers,
  });
}

const routeCases: RouteCase[] = [
  {
    name: "GET",
    invoke: (route) => route.GET(request("GET")),
    mutationMock: null,
  },
  {
    name: "POST",
    invoke: (route) =>
      route.POST(
        request("POST", {
          category: "preference",
          content: "Prefer concise summaries.",
          source: "manual",
          title: "Updates",
        }),
      ),
    mutationMock: createMemoryMock,
  },
  {
    name: "PATCH edit",
    invoke: (route) =>
      route.PATCH(
        request("PATCH", {
          action: "edit",
          category: "decision",
          content: "Use the shared boundary.",
          entryId,
          expectedVersion: 1,
          title: "Choice",
        }),
      ),
    mutationMock: updateMemoryMock,
  },
  {
    name: "PATCH auto-save",
    invoke: (route) =>
      route.PATCH(
        request("PATCH", {
          action: "set_auto_save",
          category: "preference",
          enabled: false,
        }),
      ),
    mutationMock: setAutoSaveMock,
  },
  {
    name: "DELETE",
    invoke: (route) =>
      route.DELETE(
        request("DELETE", {
          entryId,
          expectedVersion: 1,
        }),
      ),
    mutationMock: deleteMemoryMock,
  },
];

/**
 * AL-2675 (WP2a sweep; NR-68): the route binds private memory to the
 * caller's live membership in the request's tenant, read through
 * tenant_member_profiles, not to the profile's tenant column. The old cases
 * (a tenantless profile, a profile/auth tenant mismatch) are now: no live
 * membership there, and a membership read that fails; both refuse.
 */
function createSupabaseAdmin() {
  return {
    rpc: (...args: unknown[]) => {
      if (args[0] === "platform_operator_session") {
        return Promise.resolve(operatorSessionMock());
      }

      const resultPromise = Promise.resolve(profileSingleMock(...args));

      const query = Object.assign(resultPromise, {
        eq: (column: string, value: string) => {
          directoryEqMock(column, value);

          return query;
        },
        limit: (count: number) => {
          directoryLimitMock(count);

          return query;
        },
      });

      return query;
    },
    from: vi.fn((table: string) => {
      throw new Error(`Unexpected table: ${table}`);
    }),
  };
}

function expectNoMemoryAccess() {
  expect(loadViewMock).not.toHaveBeenCalled();
  expect(createMemoryMock).not.toHaveBeenCalled();
  expect(updateMemoryMock).not.toHaveBeenCalled();
  expect(setAutoSaveMock).not.toHaveBeenCalled();
  expect(deleteMemoryMock).not.toHaveBeenCalled();
}

describe("Eve admin-memory route tenant binding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAdminClientMock.mockReturnValue({
      client: createSupabaseAdmin(),
      error: null,
    });
    getAuthContextMock.mockResolvedValue(superAdminAuth);
    createAuditLoggerMock.mockReturnValue({});
    operatorSessionMock.mockReturnValue({
      data: { operator_id: "user_1" },
      error: null,
    });
    profileSingleMock.mockResolvedValue({
      data: [{ profile_id: profileId, user_id: "user_1" }],
      error: null,
    });
    loadViewMock.mockResolvedValue({ entries: [], history: [], settings: [] });
    createMemoryMock.mockResolvedValue({
      stored: true,
      entry: { id: entryId },
    });
    updateMemoryMock.mockResolvedValue({
      stored: true,
      entry: { id: entryId },
    });
    setAutoSaveMock.mockResolvedValue(undefined);
    deleteMemoryMock.mockResolvedValue(undefined);
  });

  it.each(routeCases)(
    "allows a verified platform operator to use $name",
    async ({ invoke, mutationMock }) => {
      const route =
        await import("../../../../packages/api/src/eve/admin-memory/route");

      const response = await invoke(route);

      expect(response.status).toBeLessThan(400);
      expect(profileSingleMock).toHaveBeenCalledWith(
        "tenant_member_directory",
        {
          p_tenant_id: tenantId,
        },
      );
      expect(directoryEqMock).toHaveBeenCalledWith("profile_id", profileId);
      expect(directoryEqMock).toHaveBeenCalledWith("user_id", "user_1");
      expect(directoryLimitMock).toHaveBeenCalledWith(1);
      expect(getAdminClientMock).not.toHaveBeenCalled();
      expect(loadViewMock).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerProfileId: profileId,
          tenantId,
        }),
      );

      if (mutationMock) {
        expect(mutationMock).toHaveBeenCalledWith(
          expect.objectContaining({ auth: superAdminAuth }),
        );
      }
    },
  );

  it.each(routeCases)(
    "refuses a tenant administrator without a verified operator session before $name memory access",
    async ({ invoke }) => {
      getAuthContextMock.mockResolvedValue({
        ...superAdminAuth,
        email: "admin@example.com",
        role: "admin" as const,
      });
      operatorSessionMock.mockReturnValue({
        data: null,
        error: { code: "42501", message: "operator required" },
      });

      const route =
        await import("../../../../packages/api/src/eve/admin-memory/route");

      const response = await invoke(route);

      expect(response.status).toBe(403);
      expect(profileSingleMock).not.toHaveBeenCalled();
      expectNoMemoryAccess();
    },
  );

  it.each(routeCases)(
    "denies a caller with no live membership in the request's tenant before $name memory access",
    async ({ invoke }) => {
      profileSingleMock.mockResolvedValue({ data: [], error: null });

      const route =
        await import("../../../../packages/api/src/eve/admin-memory/route");

      const response = await invoke(route);

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error:
          "Private memory requires a tenant-bound profile matching the authenticated tenant.",
        requestId: expect.any(String),
      });
      expectNoMemoryAccess();
    },
  );

  it.each(routeCases)(
    "fails closed when the membership read fails before $name memory access",
    async ({ invoke }) => {
      profileSingleMock.mockResolvedValue({
        data: null,
        error: { message: "membership read failed" },
      });

      const route =
        await import("../../../../packages/api/src/eve/admin-memory/route");

      const response = await invoke(route);

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error:
          "Private memory requires a tenant-bound profile matching the authenticated tenant.",
        requestId: expect.any(String),
      });
      expectNoMemoryAccess();
    },
  );
});
