import { expect, test } from "vitest";

import {
  assertActorPermissions,
  assertExpectedRevisionMatches,
  assertStagedGiftBelongsToContribution,
  requireStringPayload,
} from "../../src/admin/contribution-operations/action-runtime";
import { evaluateEmailConsentRecord } from "../../src/email/consent";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";

import type { ExecuteContributionActionInput } from "../../src/admin/contribution-operations/types";

const action: ExecuteContributionActionInput = {
  tenantId: "org",
  contributionId: "gift",
  actorProfileId: "staff",
  actorPermissions: [],
  sourceSurface: "api",
  command: { type: "resend_receipt", extras: {} },
};

test("requires a nonblank staged ID even when the requested ID is empty", async () => {
  for (const id of ["", " \t", 0, false, null, undefined, { value: "id" }]) {
    const dependencies = {
      loadContributionDetail: async (input: {
        tenantId: string;
        contributionId: string;
      }) => {
        expect(input).toStrictEqual({
          tenantId: "org",
          contributionId: "gift",
        });

        return { stagedGift: { id } };
      },
    };

    await expect(
      assertStagedGiftBelongsToContribution({ ...action, dependencies }, ""),
    ).rejects.toMatchObject({
      status: 404,
      message: "Staged gift not found for contribution.",
    });
  }
});

test("requires permission and separates trimmed payload IDs from exact revisions", () => {
  expect(() =>
    assertActorPermissions(action, { requiresApproval: false }),
  ).toThrow(expect.objectContaining({ status: 403 }));
  expect(requireStringPayload({ id: "  a " }, "id")).toBe("a");

  for (const id of [" ", 0, { value: "a" }]) {
    expect(() => requireStringPayload({ id }, "id")).toThrow(
      expect.objectContaining({ status: 400, message: "id is required." }),
    );
  }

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
