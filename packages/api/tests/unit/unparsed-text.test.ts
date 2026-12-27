import { expect, test } from "vitest";

import { assertExpectedRevisionMatches } from "../../src/admin/contribution-operations/action-runtime";
import { evaluateEmailConsentRecord } from "../../src/email/consent";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";

test("compares the exact revision, so surrounding blanks make it stale", () => {
  expect(() =>
    assertExpectedRevisionMatches(
      { expectedRevision: "a" },
      { revision: " a " },
    ),
  ).toThrow(expect.objectContaining({ status: 409 }));
});

test("preserves suppression ID whitespace and rejects non-text IDs without losing the block", async () => {
  const supabaseAdmin = createFakeSupabaseClient(async (request) => {
    const url = postgrestRequestUrl(request);

    if (url.pathname.endsWith("/rpc/mail_suppression_key")) {
      return Response.json("a@example.test");
    }

    expect(url.pathname).toBe("/rest/v1/email_suppressions");
    expect(url.searchParams.get("tenant_id")).toBe("eq.org");

    return Response.json(
      [" id ", " ", 0, false, { value: "id" }].map((id) => ({
        id,
        suppression_type: "bounce",
      })),
    );
  });

  await expect(
    evaluateEmailConsentRecord({
      supabaseAdmin,
      tenantId: "org",
      email: "a@example.test",
      hardSuppressionsOnly: true,
      messageType: "transactional",
    }),
  ).resolves.toMatchObject({
    allowed: false,
    reason: "suppressed",
    suppressions: [" id ", null, null, null, null].map((id) => ({
      id,
      type: "bounce",
    })),
  });
});
