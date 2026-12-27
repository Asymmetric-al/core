import {
  adminClient as getAdminClientMock,
  eveCookie,
  eveRequest,
  stubEveSession,
} from "./eve-route-fixture";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthenticatedContext, getAuthContext } from "@asym/auth/context";
import { createEveAdminMemoryRoutes } from "../../../../packages/api/src/eve/admin-memory/route";
import type {
  createEveAdminMemory,
  updateEveAdminMemory,
  setEveAdminMemoryAutoSave,
  deleteEveAdminMemory,
} from "../../../../packages/api/src/eve/admin-memory/control";
import type { loadEveAdminMemoryAdminView } from "../../../../packages/api/src/eve/admin-memory/store";
import { z } from "zod";

const getAuthContextMock = vi.fn<typeof getAuthContext>();
const loadViewMock = vi.fn<typeof loadEveAdminMemoryAdminView>();
const createMemoryMock = vi.fn<typeof createEveAdminMemory>();
const updateMemoryMock = vi.fn<typeof updateEveAdminMemory>();
const setAutoSaveMock = vi.fn<typeof setEveAdminMemoryAutoSave>();
const deleteMemoryMock = vi.fn<typeof deleteEveAdminMemory>();

const profileSingleMock =
  vi.fn<
    (
      ...args: unknown[]
    ) => Promise<{ data: object[] | null; error: { message: string } | null }>
  >();

const directoryFilters = vi.fn<(filters: URLSearchParams) => void>();
const operatorSessionMock = vi.fn<() => { data: unknown; error: unknown }>();

async function directory(url: URL, call: Request) {
  const args: unknown = await call.json();

  if (url.pathname === "/rest/v1/rpc/platform_operator_session") {
    z.strictObject({}).parse(args);
    const { data, error } = operatorSessionMock();

    return Response.json(error ?? data, { status: error === null ? 200 : 403 });
  }

  if (url.pathname !== "/rest/v1/rpc/tenant_member_directory") {
    throw new Error(`Unexpected memory request ${url.pathname}`);
  }

  directoryFilters(url.searchParams);

  const { data, error } = await profileSingleMock(
    "tenant_member_directory",
    args,
  );

  return Response.json(error ?? data, { status: error === null ? 200 : 400 });
}

function expectNoMemoryAccess() {
  expect(loadViewMock).not.toHaveBeenCalled();
  expect(createMemoryMock).not.toHaveBeenCalled();
  expect(updateMemoryMock).not.toHaveBeenCalled();
  expect(setAutoSaveMock).not.toHaveBeenCalled();
  expect(deleteMemoryMock).not.toHaveBeenCalled();
}

const tenantId = "00000000-0000-4000-8000-000000000001";
const profileId = "00000000-0000-4000-8000-000000000002";
const entryId = "00000000-0000-4000-8000-000000000003";

const superAdminAuth = {
  userId: "user_1",
  email: "super-admin@example.com",
  tenantId,
  profileId,
  role: "super_admin",
  memberships: [
    {
      tenantId,
      role: "staff",
      staffRole: "development",
      isTenantAdmin: true,
      isActive: true,
    },
  ],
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

const handlers = createEveAdminMemoryRoutes({
  readAuth: getAuthContextMock,
  loadEveAdminMemoryAdminView: loadViewMock,
  createEveAdminMemory: createMemoryMock,
  updateEveAdminMemory: updateMemoryMock,
  setEveAdminMemoryAutoSave: setAutoSaveMock,
  deleteEveAdminMemory: deleteMemoryMock,
});

type RouteModule = typeof handlers;

type RouteCase = {
  invoke: (route: RouteModule) => Promise<Response>;
  mutationMock:
    | typeof createMemoryMock
    | typeof updateMemoryMock
    | typeof deleteMemoryMock
    | typeof setAutoSaveMock
    | null;
  name: string;
};

function request(method: string, body?: unknown): NextRequest {
  const headers = new Headers({ cookie: eveCookie(superAdminAuth.userId) });

  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }

  return new NextRequest(
    "https://admin.example.test/api/admin/eve/admin-memory",
    {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers,
    },
  );
}

const routeCases: RouteCase[] = [
  {
    name: "GET",
    invoke: (route) => eveRequest(request("GET"), route.GET),
    mutationMock: null,
  },
  {
    name: "POST",
    invoke: (route) =>
      eveRequest(
        request("POST", {
          category: "preference",
          content: "Prefer concise summaries.",
          source: "manual",
          title: "Updates",
        }),
        route.POST,
      ),
    mutationMock: createMemoryMock,
  },
  {
    name: "PATCH edit",
    invoke: (route) =>
      eveRequest(
        request("PATCH", {
          action: "edit",
          category: "decision",
          content: "Use the shared boundary.",
          entryId,
          expectedVersion: 1,
          title: "Choice",
        }),
        route.PATCH,
      ),
    mutationMock: updateMemoryMock,
  },
  {
    name: "PATCH auto-save",
    invoke: (route) =>
      eveRequest(
        request("PATCH", {
          action: "set_auto_save",
          category: "preference",
          enabled: false,
        }),
        route.PATCH,
      ),
    mutationMock: setAutoSaveMock,
  },
  {
    name: "DELETE",
    invoke: (route) =>
      eveRequest(
        request("DELETE", {
          entryId,
          expectedVersion: 1,
        }),
        route.DELETE,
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
describe("Eve admin-memory route tenant binding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubEveSession(
      {
        userId: superAdminAuth.userId,
        profileId,
        tenantId,
        assignmentId: superAdminAuth.assignment.assignmentId,
        role: "staff",
        isTenantAdmin: true,
        staffRole: "development",
        email: superAdminAuth.email,
        revision: "1",
      },
      directory,
    );
    getAuthContextMock.mockResolvedValue(superAdminAuth);
    operatorSessionMock.mockReturnValue({
      data: { operator_id: "user_1" },
      error: null,
    });
    profileSingleMock.mockResolvedValue({
      data: [{ profile_id: profileId, user_id: "user_1" }],
      error: null,
    });
    loadViewMock.mockResolvedValue({ entries: [], history: [], settings: [] });

    const entry = {
      id: entryId,
      ownerProfileId: profileId,
      tenantId,
      scopeType: "admin_private",
      title: "Updates",
      category: "preference",
      content: "Prefer concise summaries.",
      version: 1,
      isDeleted: false,
      source: "manual",
      createdAt: "2026-07-18T10:30:00Z",
      updatedAt: "2026-07-18T10:30:00Z",
    } as const;

    createMemoryMock.mockResolvedValue({ stored: true, entry });
    updateMemoryMock.mockResolvedValue({
      stored: true,
      entry: {
        ...entry,
        version: 2,
        title: "Choice",
        category: "decision",
        content: "Use the shared boundary.",
      },
    });
    setAutoSaveMock.mockResolvedValue(undefined);
    deleteMemoryMock.mockResolvedValue(undefined);
  });

  it.each([
    ["", false],
    ["false", false],
    ["true", true],
  ] as const)(
    "pages the verified operator's search with includeDeleted=%s",
    async (value, includeDeleted) => {
      const updatedAt = "2026-12-01T12:00:00.123456+00:00";

      const params = new URLSearchParams({
        query: " concise ",
        match: "contains",
        afterId: entryId,
        afterUpdatedAt: updatedAt,
      });

      if (value) {
        params.set("includeDeleted", value);
      }

      const get = request("GET");

      const response = await eveRequest(
        new NextRequest(`${get.url}?${params}`, { headers: get.headers }),
        handlers.GET,
      );

      expect(response.status).toBe(200);
      expect(loadViewMock).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerProfileId: profileId,
          tenantId,
          query: "concise",
          match: "contains",
          includeDeleted,
          after: { id: entryId, updatedAt },
        }),
      );
    },
  );

  it.each([
    "includeDeleted=maybe",
    `afterId=${entryId}`,
    "afterUpdatedAt=2026-12-01T12:00:00Z",
    `afterId=${entryId}&afterUpdatedAt=bad`,
    "afterId=bad&afterUpdatedAt=2026-12-01T12:00:00Z",
  ])(
    "rejects an invalid entry filter or cursor before reading (%s)",
    async (params) => {
      const get = request("GET");

      const response = await eveRequest(
        new NextRequest(`${get.url}?${params}`, { headers: get.headers }),
        handlers.GET,
      );

      expect(response.status).toBe(400);
      expectNoMemoryAccess();
    },
  );

  it.each(routeCases)(
    "allows a verified platform operator to use $name",
    async ({ invoke, mutationMock }) => {
      const response = await invoke(handlers);

      expect(response.status).toBeLessThan(400);
      expect(profileSingleMock).toHaveBeenCalledWith(
        "tenant_member_directory",
        {
          p_tenant_id: tenantId,
        },
      );
      expect(directoryFilters).toHaveBeenCalledOnce();
      expect(
        Object.fromEntries(directoryFilters.mock.calls[0]?.[0] ?? []),
      ).toEqual({
        profile_id: `eq.${profileId}`,
        user_id: "eq.user_1",
        limit: "1",
      });
      expect(getAdminClientMock).not.toHaveBeenCalled();
      expect(loadViewMock).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerProfileId: profileId,
          tenantId,
        }),
      );

      if (mutationMock === null) {
        return;
      }

      expect(mutationMock).toHaveBeenCalledWith(
        expect.objectContaining({ auth: superAdminAuth }),
      );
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

      const response = await invoke(handlers);

      expect(response.status).toBe(403);
      expect(profileSingleMock).not.toHaveBeenCalled();
      expectNoMemoryAccess();
    },
  );

  it.each(routeCases)(
    "denies a caller with no live membership in the request's tenant before $name memory access",
    async ({ invoke }) => {
      profileSingleMock.mockResolvedValue({ data: [], error: null });

      const response = await invoke(handlers);

      expect(response.status).toBe(403);
      const requestId: unknown = expect.any(String);

      await expect(response.json()).resolves.toEqual({
        error:
          "Private memory requires a tenant-bound profile matching the authenticated tenant.",
        requestId,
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

      const response = await invoke(handlers);

      expect(response.status).toBe(403);
      const requestId: unknown = expect.any(String);

      await expect(response.json()).resolves.toEqual({
        error:
          "Private memory requires a tenant-bound profile matching the authenticated tenant.",
        requestId,
      });
      expectNoMemoryAccess();
    },
  );
});
