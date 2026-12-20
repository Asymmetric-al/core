import { expect, test } from "vitest";
import { z } from "zod";

import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";
import { supabaseSupportHubAdapter } from "../../src/admin/support-hub/adapter/supabase";
import { SupportCannedResponseError } from "../../src/admin/support-hub/canned-response-error";
import { runWithSupportHubRequestContext } from "../../src/admin/support-hub/request-context";
import { toApiErrorResponse } from "../../src/admin/support-hub/route-helpers";

const upsertBodySchema = z.object({ tenant_id: z.string() });

function failingUpsertSession(error: { code: string; message: string }) {
  const upserts: { onConflict: string | null; body: { tenant_id: string } }[] =
    [];

  const sessionClient = createFakeSupabaseClient(async (input, init) => {
    const url = postgrestRequestUrl(input);
    const body = await parsePostgrestJsonBody(init, upsertBodySchema);
    upserts.push({ onConflict: url.searchParams.get("on_conflict"), body });

    return Response.json(error, { status: 409 });
  });

  return { sessionClient, upserts };
}

async function saveFailure(
  sessionClient: ReturnType<typeof createFakeSupabaseClient>,
  bodyText: string,
): Promise<Error> {
  try {
    await runWithSupportHubRequestContext(
      { tenantId: "tenant-a", sessionClient },
      () =>
        supabaseSupportHubAdapter.cannedResponses.save({
          shortCode: "receipt",
          title: "Receipt",
          ownerAgentId: null,
          bodyText,
        }),
    );
  } catch (error: unknown) {
    if (error instanceof Error) {
      return error;
    }

    throw new TypeError("Expected an Error from canned response save", {
      cause: error,
    });
  }

  throw new Error("Expected canned response save to fail");
}

test("maps the atomic shortcode index conflict to a safe typed API error", async () => {
  const { sessionClient, upserts } = failingUpsertSession({
    code: "23505",
    message:
      'duplicate key violates unique constraint "support_canned_responses_tenant_owner_short_code_uq"',
  });

  const error = await saveFailure(sessionClient, "Thank you");

  expect(error).toBeInstanceOf(SupportCannedResponseError);
  expect(upserts).toEqual([
    { onConflict: "tenant_id,id", body: { tenant_id: "tenant-a" } },
  ]);
  const response = toApiErrorResponse(error, "Could not save.");
  expect(response.status).toBe(409);
  await expect(response.json()).resolves.toEqual({
    error: "This shortcode is already in use.",
  });
});

test("does not misclassify unrelated database errors as shortcode collisions", async () => {
  const { sessionClient } = failingUpsertSession({
    code: "23505",
    message: "other_private_constraint",
  });

  const error = await saveFailure(sessionClient, "Thanks");

  const response = toApiErrorResponse(error, "Could not save.");
  expect(response.status).toBe(500);
  await expect(response.json()).resolves.toEqual({ error: "Could not save." });
});
