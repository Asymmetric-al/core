import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/shared/with-operation", () => ({
  withOperation: (handler: unknown) => handler,
}));

import { GET } from "../../src/admin/missionary-directory";

const handler = GET as unknown as (ctx: {
  sessionClient: { rpc: ReturnType<typeof vi.fn> };
  auth: { role: string; tenantId: string };
  request: NextRequest;
}) => Promise<Response>;

describe("admin missionary directory context", () => {
  it("returns nullable identifying context and retains paging constraints", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [
        {
          id: "m1",
          tenant_id: "t1",
          location: "Bangkok",
          mission_field: "Thailand",
          full_name: "Sam",
          display_name: null,
          has_profile: true,
        },
        {
          id: "m2",
          tenant_id: "t1",
          location: null,
          mission_field: null,
          full_name: null,
          display_name: null,
          has_profile: false,
        },
      ],
      error: null,
    });

    const response = await handler({
      sessionClient: { rpc },
      auth: { tenantId: "t1", role: "staff" },
      request: new NextRequest(
        "https://example.com/api/admin/missionaries?offset=10&limit=20",
      ),
    });

    expect(rpc).toHaveBeenCalledWith("admin_missionary_directory_rows", {
      p_limit: 20,
      p_offset: 10,
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      missionaries: [
        {
          id: "m1",
          tenant_id: "t1",
          location: "Bangkok",
          missionField: "Thailand",
          profile: { full_name: "Sam", display_name: null },
        },
        {
          id: "m2",
          tenant_id: "t1",
          location: null,
          missionField: null,
          profile: null,
        },
      ],
    });
  });

  it("reports a failed directory read for a tenant-scoped directory", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { message: "Lookup failed" },
    });

    const response = await handler({
      sessionClient: { rpc },
      auth: { tenantId: "t1", role: "staff" },
      request: new NextRequest("https://example.com/api/admin/missionaries"),
    });

    expect(rpc).toHaveBeenCalledWith("admin_missionary_directory_rows", {
      p_limit: 50,
      p_offset: 0,
    });
    expect(response.status).toBe(500);
  });
});
