import { beforeEach, expect, test, vi } from "vitest";

import { donorPortalLinkRedirect } from "../../../packages/api/src/auth/donor-portal-admission";

const state = vi.hoisted(() => ({
  lookup: vi.fn(),
  client: vi.fn(),
  operator: vi.fn(),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: state.client,
}));

vi.mock("../../../packages/api/src/shared/queries", () => ({
  findOwnDonor: state.lookup,
}));

const scope = {
  userId: "giver",
  tenantId: "org",
  assignmentId: "assignment",
  addressPrefix: "",
};

beforeEach(() => {
  vi.resetAllMocks();
  state.client.mockResolvedValue({ rpc: state.operator });
  state.operator.mockResolvedValue({ data: false, error: null });
});

test.each([
  ["found", null],
  ["none", "/auth/claim"],
  ["multiple", "/no-access"],
])("routes the scoped portal lookup %s", async (status, expected) => {
  state.lookup.mockResolvedValue({ status });
  await expect(donorPortalLinkRedirect(scope)).resolves.toBe(expected);
  expect(state.client).toHaveBeenCalledWith({
    tenantId: scope.tenantId,
    assignmentId: scope.assignmentId,
  });
  expect(state.lookup).toHaveBeenCalledWith(expect.anything(), {
    userId: scope.userId,
    tenantId: scope.tenantId,
  });
});

test("refuses an unreadable donor record or an unlinked operator", async () => {
  state.lookup
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValue({ status: "none" });
  state.operator.mockResolvedValue({ data: true, error: null });
  await expect(donorPortalLinkRedirect(scope)).resolves.toBe("/no-access");
  await expect(donorPortalLinkRedirect(scope)).resolves.toBe("/no-access");
});
