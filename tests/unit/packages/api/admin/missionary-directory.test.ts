import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { GET } from "../../../../../packages/api/src/admin/missionary-directory";

const { getAdminClientMock } = vi.hoisted(() => ({
  getAdminClientMock: vi.fn(() => {
    throw new Error("getAdminClient must not be called");
  }),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: getAdminClientMock,
}));

vi.mock("../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (handler: unknown) => handler,
  withPlatformOperation: () => {
    throw new Error(
      "missionary-directory must use withOperation, not withPlatformOperation",
    );
  },
}));

const handler = GET as unknown as (context: unknown) => Promise<Response>;

describe("admin missionary directory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads public.admin_missionary_directory_rows via sessionClient, distinguishes linked/null-label/unlinked/restricted workers, and omits has_profile and care/funding/birth fields", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [
        {
          id: "m-labeled",
          tenant_id: "tenant-a",
          location: "Nairobi",
          mission_field: "East Africa",
          full_name: "Grace Labeled Full",
          display_name: "Grace Labeled",
          has_profile: true,
        },
        {
          id: "m-null-labels",
          tenant_id: "tenant-a",
          location: "Lima",
          mission_field: "Andes",
          full_name: null,
          display_name: null,
          has_profile: true,
        },
        {
          id: "m-unlinked",
          tenant_id: "tenant-a",
          location: "Bangkok",
          mission_field: "Southeast Asia",
          full_name: null,
          display_name: null,
          has_profile: false,
        },
        {
          id: "m-restricted",
          tenant_id: "tenant-a",
          location: "Undisclosed",
          mission_field: "Central Asia",
          full_name: null,
          display_name: "Alias Cedar",
          has_profile: true,
        },
      ],
      error: null,
    });

    const response = await handler({
      sessionClient: { rpc },
      auth: { role: "staff", tenantId: "tenant-a" },
      request: new Request(
        "http://admin.test/api/admin/missionaries?limit=25&offset=10",
      ),
    });

    expect(response.status).toBe(200);
    expect(getAdminClientMock).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "admin_missionary_directory_rows",
      { p_limit: 25, p_offset: 10 },
    );

    const body = z
      .object({ missionaries: z.array(z.unknown()) })
      .parse(await response.json());

    expect(body.missionaries).toEqual([
      {
        id: "m-labeled",
        location: "Nairobi",
        missionField: "East Africa",
        tenant_id: "tenant-a",
        profile: {
          full_name: "Grace Labeled Full",
          display_name: "Grace Labeled",
        },
      },
      {
        id: "m-null-labels",
        location: "Lima",
        missionField: "Andes",
        tenant_id: "tenant-a",
        profile: { full_name: null, display_name: null },
      },
      {
        id: "m-unlinked",
        location: "Bangkok",
        missionField: "Southeast Asia",
        tenant_id: "tenant-a",
        profile: null,
      },
      {
        id: "m-restricted",
        location: "Undisclosed",
        missionField: "Central Asia",
        tenant_id: "tenant-a",
        profile: { full_name: null, display_name: "Alias Cedar" },
      },
    ]);

    for (const row of body.missionaries) {
      expect(row).not.toHaveProperty("has_profile");
      expect(row).not.toHaveProperty("mission_field");
      expect(row).not.toHaveProperty("health_status");
      expect(row).not.toHaveProperty("last_check_in");
      expect(row).not.toHaveProperty("manual_attention");
      expect(row).not.toHaveProperty("health_signals");
      expect(row).not.toHaveProperty("funding_goal");
      expect(row).not.toHaveProperty("current_funding");
      expect(row).not.toHaveProperty("birth_date");
    }
  });

  it("clamps limit and offset bounds and rejects malformed RPC rows with 500", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [{ id: 123, bad: true }],
      error: null,
    });

    const response = await handler({
      sessionClient: { rpc },
      auth: { role: "staff", tenantId: "tenant-a" },
      request: new Request(
        "http://admin.test/api/admin/missionaries?limit=999&offset=-5",
      ),
    });

    expect(rpc).toHaveBeenCalledWith("admin_missionary_directory_rows", {
      p_limit: 200,
      p_offset: 0,
    });
    expect(response.status).toBe(500);
  });
});
