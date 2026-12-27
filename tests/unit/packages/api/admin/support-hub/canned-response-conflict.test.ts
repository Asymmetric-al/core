import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { expect, test, vi } from "vitest";
import { supabaseSupportHubAdapter } from "../../../../../../packages/api/src/admin/support-hub/adapter/supabase";
import { runWithSupportHubRequestContext } from "../../../../../../packages/api/src/admin/support-hub/request-context";
import { toApiErrorResponse } from "../../../../../../packages/api/src/admin/support-hub/route-helpers";
import { SupportCannedResponseError } from "../../../../../../packages/api/src/admin/support-hub/canned-response-error";

const upsert = vi.fn();

function conflictingSession(message: string) {
  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    if (
      pathname !== "/rest/v1/support_canned_responses" ||
      init?.method !== "POST"
    ) {
      throw new Error("Unexpected canned response request");
    }

    upsert(await parsePostgrestJsonBody(init, z.record(z.string(), z.json())), {
      onConflict: searchParams.get("on_conflict"),
    });

    return Response.json({ code: "23505", message }, { status: 409 });
  });
}

test("maps the atomic shortcode index conflict to a safe typed API error", async () => {
  const sessionClient = conflictingSession(
    'duplicate key violates unique constraint "support_canned_responses_tenant_owner_short_code_uq"',
  );

  const error = await runWithSupportHubRequestContext(
    { tenantId: "tenant-a", sessionClient },
    () =>
      supabaseSupportHubAdapter.cannedResponses.save({
        shortCode: "receipt",
        title: "Receipt",
        ownerAgentId: null,
        bodyText: "Thank you",
      }),
  ).catch((error_: unknown) => error_);

  expect(error).toBeInstanceOf(SupportCannedResponseError);
  expect(upsert).toHaveBeenCalledExactlyOnceWith(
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
  const sessionClient = conflictingSession("other_private_constraint");

  const error = await runWithSupportHubRequestContext(
    { tenantId: "tenant-a", sessionClient },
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
