import { serviceClient as getAdminClientMock } from "./staff-clients";
import { NextRequest } from "next/server";
import {
  administrator,
  callerHeaders,
  rpcFetch,
} from "./organization-funds-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { GET } from "../../../../../packages/api/src/admin/missionary-directory";

const staff = {
  ...administrator,
  staffRole: "development",
  isTenantAdmin: false,
} satisfies typeof administrator;

const transport = vi.fn<typeof fetch>();

function serve(rpc: Parameters<typeof rpcFetch>[1]) {
  const dispatch = rpcFetch(staff, rpc);
  transport.mockImplementation(async (input, init) => {
    const call = new Request(input, init);
    const url = new URL(call.url);
    const { pathname } = url;

    const read =
      pathname === "/auth/v1/user" || pathname === "/rest/v1/profiles";

    if (
      url.origin !== "http://127.0.0.1:54321" ||
      call.method !== (read ? "GET" : "POST") ||
      (!read &&
        pathname !== "/rest/v1/rpc/current_user_assignments" &&
        pathname !== "/rest/v1/rpc/admin_missionary_directory_rows")
    ) {
      throw new Error(`Unexpected directory request ${url}`);
    }

    return await dispatch(call);
  });
  vi.stubGlobal("fetch", transport);
}

afterEach(() => {
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});

describe("admin missionary directory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads public.admin_missionary_directory_rows via sessionClient, distinguishes linked/null-label/unlinked/restricted workers, names a worker with no login, and omits has_profile and care/funding/birth fields", async () => {
    const rpc = vi
      .fn<
        (
          name: string,
          args: import("@asym/database/types").JsonObject,
        ) => Promise<{ data: unknown; error: null }>
      >()
      .mockResolvedValue({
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
          {
            id: "m-unlinked-named",
            tenant_id: "tenant-a",
            location: "Accra",
            mission_field: "West Africa",
            full_name: "Esther Imported",
            display_name: "Esther Imported",
            has_profile: false,
          },
          {
            id: "m-unlinked-restricted",
            tenant_id: "tenant-a",
            location: null,
            mission_field: null,
            full_name: null,
            display_name: "Alias Juniper",
            has_profile: false,
          },
        ],
        error: null,
      });

    serve(rpc);

    const response = await GET(
      new NextRequest(
        "http://admin.test/api/admin/missionaries?limit=25&offset=10",
        { headers: callerHeaders(staff) },
      ),
    );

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
      {
        id: "m-unlinked-named",
        location: "Accra",
        missionField: "West Africa",
        tenant_id: "tenant-a",
        profile: {
          full_name: "Esther Imported",
          display_name: "Esther Imported",
        },
      },
      {
        id: "m-unlinked-restricted",
        location: null,
        missionField: null,
        tenant_id: "tenant-a",
        profile: { full_name: null, display_name: "Alias Juniper" },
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
    const rpc = vi
      .fn<
        (
          name: string,
          args: import("@asym/database/types").JsonObject,
        ) => Promise<{ data: unknown; error: null }>
      >()
      .mockResolvedValue({
        data: [{ id: 123, bad: true }],
        error: null,
      });

    serve(rpc);

    const response = await GET(
      new NextRequest(
        "http://admin.test/api/admin/missionaries?limit=999&offset=-5",
        { headers: callerHeaders(staff) },
      ),
    );

    expect(rpc).toHaveBeenCalledWith("admin_missionary_directory_rows", {
      p_limit: 200,
      p_offset: 0,
    });
    expect(response.status).toBe(500);
  });
});
