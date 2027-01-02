import { NextRequest } from "next/server";
import { expect, test, vi } from "vitest";

import { loadWithLimits } from "../../../../../packages/api/tests/fixtures/cms-capacity";
import { staffRequests, staffRpc } from "../admin/staff-requests";

const USER = "00000000-0000-4000-9000-000000000001";
const TENANT = "00000000-0000-4000-8000-0000000000a1";
const ASSIGNMENT = "00000000-0000-4000-8000-00000000a0a2";
const PICTURE = "00000000-0000-4000-8000-00000000c0c1";

const command =
  vi.fn<
    (name: string, args: unknown) => Promise<{ data: unknown; error: unknown }>
  >();

const staff = staffRequests("contain-fixture", (url, request) =>
  staffRpc(url, request, USER, TENANT, command),
);

test("contains a picture with a reason of up to 500 characters while the limit for reasons is broken", async () => {
  const { POST } = await loadWithLimits(
    [["picture.reasonCharacters", 0]],
    () => import("../../../../../packages/api/src/cms/media/contain"),
  );

  staff.select({
    userId: USER,
    email: "member@example.org",
    tenantId: TENANT,
    role: "staff",
    staffRole: "development",
    isTenantAdmin: false,
    assignmentId: ASSIGNMENT,
    revision: "1",
    profileId: "00000000-0000-4000-8000-000000000001",
  });
  command.mockResolvedValue({
    data: { asset_id: PICTURE, contained_at: "2026-12-01T08:00:00.000Z" },
    error: null,
  });

  const send = async (reason: string) => {
    const response = await POST(
      new NextRequest("https://admin.example.test/api/cms/media/contain", {
        method: "POST",
        headers: { "content-type": "application/json", ...staff.headers() },
        body: JSON.stringify({ assetId: PICTURE, reason }),
      }),
    );

    return response.status;
  };

  await expect(send("r".repeat(501))).resolves.toBe(400);
  expect(command).not.toHaveBeenCalled();
  await expect(send("r".repeat(500))).resolves.toBe(200);
  expect(command).toHaveBeenCalledExactlyOnceWith("contain_media_asset", {
    p_tenant_id: TENANT,
    p_asset_id: PICTURE,
    p_reason: "r".repeat(500),
  });
});
