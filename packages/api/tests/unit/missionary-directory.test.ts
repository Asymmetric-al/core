import { callerHeaders, offlineCaller, tenantId } from "./offline-supabase";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { GET } from "../../src/admin/missionary-directory";

function directory(answer: Response) {
  const rpc = vi.fn();
  offlineCaller(async (url, request) => {
    rpc(url.pathname.replace("/rest/v1/rpc/", ""), await request.json());

    return answer;
  });

  return rpc;
}

describe("admin missionary directory context", () => {
  it("returns nullable identifying context and retains paging constraints", async () => {
    const rpc = directory(
      Response.json([
        {
          id: "m1",
          tenant_id: tenantId,
          location: "Bangkok",
          mission_field: "Thailand",
          full_name: "Sam",
          display_name: null,
          has_profile: true,
        },
        {
          id: "m2",
          tenant_id: tenantId,
          location: null,
          mission_field: null,
          full_name: null,
          display_name: null,
          has_profile: false,
        },
      ]),
    );

    const response = await GET(
      new NextRequest(
        "https://example.com/api/admin/missionaries?offset=10&limit=20",
        { headers: callerHeaders() },
      ),
    );

    expect(rpc).toHaveBeenCalledWith("admin_missionary_directory_rows", {
      p_limit: 20,
      p_offset: 10,
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      missionaries: [
        {
          id: "m1",
          tenant_id: tenantId,
          location: "Bangkok",
          missionField: "Thailand",
          profile: { full_name: "Sam", display_name: null },
        },
        {
          id: "m2",
          tenant_id: tenantId,
          location: null,
          missionField: null,
          profile: null,
        },
      ],
    });
  });

  it("reports a failed directory read for a tenant-scoped directory", async () => {
    const rpc = directory(
      Response.json({ message: "Lookup failed" }, { status: 500 }),
    );

    const response = await GET(
      new NextRequest("https://example.com/api/admin/missionaries", {
        headers: callerHeaders(),
      }),
    );

    expect(rpc).toHaveBeenCalledWith("admin_missionary_directory_rows", {
      p_limit: 50,
      p_offset: 0,
    });
    expect(response.status).toBe(500);
  });
});
