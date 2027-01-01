import { offlineRequests } from "../staff-requests";
import { inMemorySupportHubAdapter } from "../../../../../../packages/api/src/admin/support-hub/adapter";
import {
  assert,
  aroundEach,
  afterEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { membershipsForRole } from "../../../../../fixtures/auth-memberships";

import {
  readJsonBody,
  requireSupportHubAccess,
  toApiErrorResponse,
} from "../../../../../../packages/api/src/admin/support-hub/route-helpers";
import { SupportHubDbError } from "../../../../../../packages/api/src/admin/support-hub/adapter/db-error";
import { assignmentOutdated } from "../../../../../../packages/api/src/admin/support-hub/conflict";
import { assignmentChanged } from "../../../../../../packages/api/src/admin/support-hub/assignment";
import {
  assignConversationBodySchema,
  saveBusinessHoursSchema,
  saveLabelSchema,
} from "../../../../../../packages/api/src/admin/support-hub/schemas";

import type { getAuthContext } from "@asym/auth/context";
import { runWithSupportRouteServices } from "../../../../../../packages/api/src/admin/support-hub/route-services";

offlineRequests(async () => {
  throw new Error("Unexpected external request");
});

const getAuthContextMock = vi.fn<typeof getAuthContext>();

aroundEach(async (run) => {
  await runWithSupportRouteServices(
    { readAuth: getAuthContextMock, adapter: inMemorySupportHubAdapter },
    run,
  );
});

afterEach(() => {
  getAuthContextMock.mockReset();
});

describe("requireSupportHubAccess", () => {
  const authRequest = new Request("https://example.org/api/admin/support");

  it("returns 401 when the caller is not authenticated", async () => {
    getAuthContextMock.mockResolvedValue({
      isAuthenticated: false,
      email: null,
      role: null,
      memberships: [],
      profileId: null,
      userId: null,
      tenantId: null,
    });
    const result = await requireSupportHubAccess(authRequest);
    assert.isFalse(result.ok);

    expect(result.response.status).toBe(401);
    expect(getAuthContextMock).toHaveBeenCalledWith(authRequest);
  });

  it("returns 403 when the caller lacks admin.dashboard.access (a donor)", async () => {
    getAuthContextMock.mockResolvedValue({
      isAuthenticated: true,
      profileId: "profile-1",
      userId: "user-1",
      tenantId: "tenant-1",
      role: "donor",
      email: null,
      // AL-2675: authority is the membership the request acts under.
      memberships: membershipsForRole("donor", "tenant-1"),
    });
    const result = await requireSupportHubAccess(authRequest);
    assert.isFalse(result.ok);

    expect(result.response.status).toBe(403);
  });

  it("returns the typed context for a staff caller (D-18, AL-2675: the context no longer carries isSuperAdmin; no membership ever set it)", async () => {
    getAuthContextMock.mockResolvedValue({
      isAuthenticated: true,
      profileId: "profile-1",
      userId: "user-1",
      email: "user-1@example.com",
      tenantId: "tenant-1",
      role: "staff",
      // AL-2675: authority is the membership the request acts under.
      memberships: membershipsForRole("staff", "tenant-1"),
    });
    const result = await requireSupportHubAccess(authRequest);
    assert.isTrue(result.ok);

    expect(result.context).toEqual({
      tenantId: "tenant-1",
      userId: "user-1",
      userEmail: "user-1@example.com",
      canManageAll: false,
    });
  });

  it("carries no super-admin flag in the context, even for a context labelled super_admin", async () => {
    getAuthContextMock.mockResolvedValue({
      isAuthenticated: true,
      profileId: "profile-1",
      userId: "user-3",
      email: "user-3@example.com",
      tenantId: "tenant-1",
      role: "super_admin",
      memberships: membershipsForRole("staff", "tenant-1"),
    });
    const result = await requireSupportHubAccess(authRequest);
    assert.isTrue(result.ok);

    expect(result.context).not.toHaveProperty("isSuperAdmin");
    expect(result.context.canManageAll).toBe(false);
  });

  it("lets the tenant administrator manage every agent's per-agent settings", async () => {
    getAuthContextMock.mockResolvedValue({
      isAuthenticated: true,
      profileId: "profile-1",
      userId: "user-2",
      email: "user-2@example.com",
      tenantId: "tenant-1",
      role: "admin",
      // AL-2675: authority is the membership the request acts under.
      memberships: membershipsForRole("admin", "tenant-1"),
    });
    const result = await requireSupportHubAccess(authRequest);
    assert.isTrue(result.ok);

    expect(result.context.canManageAll).toBe(true);
  });
});

describe("readJsonBody", () => {
  it("returns 400 for non-object bodies", async () => {
    const request = new Request("https://example.org", {
      method: "POST",
      body: JSON.stringify(["not", "an", "object"]),
      headers: { "content-type": "application/json" },
    });

    const result = await readJsonBody(request);
    assert.isFalse(result.ok);

    expect(result.response.status).toBe(400);
  });

  it("validates against the supplied schema", async () => {
    const request = new Request("https://example.org", {
      method: "POST",
      body: JSON.stringify({
        name: "",
        slug: "x",
        tone: "blue",
        description: null,
      }),
      headers: { "content-type": "application/json" },
    });

    const result = await readJsonBody(request, saveLabelSchema);
    assert.isFalse(result.ok);

    expect(result.response.status).toBe(422);
  });
});

describe("Support Hub mutation schemas", () => {
  const businessHoursInput = {
    name: "Office",
    timezone: "UTC",
    weeklySchedule: [
      {
        day: "monday",
        enabled: true,
        openTime: "09:00",
        closeTime: "17:00",
      },
    ],
    holidays: [
      {
        id: "holiday_thanksgiving",
        date: "2026-11-26",
        label: "Thanksgiving",
      },
    ],
    isDefault: true,
  };

  it("accepts date-only business-hours holiday inputs", () => {
    expect(saveBusinessHoursSchema.parse(businessHoursInput).holidays).toEqual([
      expect.objectContaining({ date: "2026-11-26" }),
    ]);
  });

  it("rejects non-ISO business-hours holiday inputs", () => {
    expect(
      saveBusinessHoursSchema.safeParse({
        ...businessHoursInput,
        holidays: [
          {
            id: "holiday_invalid",
            date: "Thanksgiving",
            label: "Thanksgiving",
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("accepts IANA business-hours timezones and trims them", () => {
    expect(
      saveBusinessHoursSchema.parse({
        ...businessHoursInput,
        timezone: " America/Chicago ",
      }).timezone,
    ).toBe("America/Chicago");
    expect(
      saveBusinessHoursSchema.parse({ ...businessHoursInput, timezone: "UTC" })
        .timezone,
    ).toBe("UTC");
  });

  it("rejects business-hours timezones that are not IANA zone names", () => {
    for (const timezone of ["Central time", "Mars/Olympus", "+05:00", " "]) {
      expect(
        saveBusinessHoursSchema.safeParse({ ...businessHoursInput, timezone })
          .success,
      ).toBe(false);
    }
  });
});

describe("assignConversationBodySchema", () => {
  const old = { conversationId: "c-1", assigneeAgentId: "a-1" };

  const wanted = {
    ...old,
    requestId: "6b1f7a0e-7d0a-4b43-9d7c-3f6d0d6b9a01",
    expectedAssigneeAgentId: null,
  };

  it("takes a request that says who had the conversation", () => {
    expect(assignConversationBodySchema.parse(wanted)).toStrictEqual({
      ...wanted,
      reason: "manual",
    });
  });

  it("knows the request of a page from before this release, and lets nothing else through", () => {
    expect(assignConversationBodySchema.parse(old)).toBeNull();

    for (const body of [
      { ...old, expectedAssigneeAgentId: null },
      { ...wanted, requestId: "again" },
      { conversationId: "c-1" },
    ]) {
      expect(assignConversationBodySchema.safeParse(body).success).toBe(false);
    }
  });
});

describe("toApiErrorResponse", () => {
  it("returns the supplied fallback for a generic error", () => {
    const response = toApiErrorResponse(new Error("boom"), "Failed.");
    expect(response.status).toBe(500);
  });

  it("says what is there now when the change came too late", async () => {
    const response = toApiErrorResponse(
      assignmentChanged({ name: "Ana" }),
      "Failed.",
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toStrictEqual({
      error: "Ana already has this conversation.",
      code: "assignment_changed",
    });
  });

  it("asks the owner of a page from before this release to reload it", async () => {
    const response = toApiErrorResponse(assignmentOutdated(), "Failed.");
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toStrictEqual({
      error:
        "This page is out of date. Reload it, then assign the conversation again.",
      code: "assignment_outdated",
    });
  });

  it.each([
    ["42501", 403],
    ["P0002", 404],
    ["22023", 422],
  ])(
    "answers a command that failed with %s as %i, without its words",
    async (code, status) => {
      const failed = new SupportHubDbError(
        "set_support_inbox_cover: private",
        code,
      );

      const response = toApiErrorResponse(failed, "Failed.");
      expect(response.status).toBe(status);
      await expect(response.text()).resolves.not.toContain("private");
    },
  );
});
