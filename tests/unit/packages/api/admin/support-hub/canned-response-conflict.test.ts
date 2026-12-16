import { beforeEach, expect, test, vi } from "vitest";
import { supabaseSupportHubAdapter } from "../../../../../../packages/api/src/admin/support-hub/adapter/supabase";
import { runWithSupportHubRequestContext } from "../../../../../../packages/api/src/admin/support-hub/request-context";
import { toApiErrorResponse } from "../../../../../../packages/api/src/admin/support-hub/route-helpers";
import { SupportCannedResponseError } from "../../../../../../packages/api/src/admin/support-hub/canned-response-error";

const mocks = vi.hoisted(() => ({ single: vi.fn(), upsert: vi.fn() }));

const sessionClient = {
  from: () => ({
    upsert: (...args: unknown[]) => {
      mocks.upsert(...args);

      return { select: () => ({ single: mocks.single }) };
    },
  }),
};

vi.mock("@asym/auth/context", () => ({
  getAuthContext: vi.fn(),
  hasAnyContextRole: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

test("maps the atomic shortcode index conflict to a safe typed API error", async () => {
  mocks.single.mockResolvedValue({
    data: null,
    error: {
      code: "23505",
      message:
        'duplicate key violates unique constraint "support_canned_responses_tenant_owner_short_code_uq"',
    },
  });

  const error = await runWithSupportHubRequestContext(
    { tenantId: "tenant-a", sessionClient: sessionClient as never },
    () =>
      supabaseSupportHubAdapter.cannedResponses.save({
        shortCode: "receipt",
        title: "Receipt",
        ownerAgentId: null,
        bodyText: "Thank you",
      }),
  ).catch((error_: unknown) => error_);

  expect(error).toBeInstanceOf(SupportCannedResponseError);
  expect(mocks.upsert).toHaveBeenCalledWith(
    expect.objectContaining({ tenant_id: "tenant-a" }),
    { onConflict: "tenant_id,id" },
  );
  const response = toApiErrorResponse(error, "Could not save.");
  expect(response.status).toBe(409);
  await expect(response.json()).resolves.toEqual({
    error: "This shortcode is already in use.",
  });
});

test("does not misclassify unrelated database errors as shortcode collisions", async () => {
  mocks.single.mockResolvedValue({
    data: null,
    error: { code: "23505", message: "other_private_constraint" },
  });

  const error = await runWithSupportHubRequestContext(
    { tenantId: "tenant-a", sessionClient: sessionClient as never },
    () =>
      supabaseSupportHubAdapter.cannedResponses.save({
        shortCode: "receipt",
        title: "Receipt",
        ownerAgentId: null,
        bodyText: "Thanks",
      }),
  ).catch((error_: unknown) => error_);

  const response = toApiErrorResponse(error, "Could not save.");
  expect(response.status).toBe(500);
  await expect(response.json()).resolves.toEqual({ error: "Could not save." });
});
