import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { Json } from "@asym/database/types";
import { describe, expect, it } from "vitest";

import { evaluateEmailConsentRecord } from "../../../../../packages/api/src/email/consent";

type Answers = Partial<Record<"donors" | "email_suppressions", Json>>;

function database(answers: Answers) {
  return createFakeSupabaseClient(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);
    const read = pathname.split("/").at(-1);

    if (read === "normalize_email" || read === "mail_suppression_key") {
      const { raw } = await parsePostgrestJsonBody(
        init,
        z.object({ raw: z.string() }),
      );

      return Response.json(raw.trim().toLowerCase());
    }

    if (read === "login_ids_at_address") {
      return Response.json([]);
    }

    if (read === "donors" || read === "email_suppressions") {
      return Response.json(read in answers ? answers[read] : []);
    }

    throw new Error(`unexpected ${pathname}`);
  });
}

const consentOf = (answers: Answers, every: boolean) =>
  evaluateEmailConsentRecord({
    supabaseAdmin: database(answers),
    tenantId: "tenant-1",
    email: "donor@example.org",
    everyDonorAtAddress: every,
    hardSuppressionsOnly: !every,
    messageType: "transactional",
  });

describe("AL-2681 P3b-2b fix 15 (t): a consent read whose rows cannot be read refuses instead of reading as nothing found", () => {
  it.each([null, { id: "d-1" }, "rows"])(
    "a donors read that answers %j, which is no list, refuses",
    async (donors) => {
      await expect(consentOf({ donors }, true)).rejects.toThrow(
        /Failed to load donor consent flags/,
      );
    },
  );

  it.each([
    [["junk"]],
    [[null]],
    [[{ id: "s-1", email: "donor@example.org", suppression_type: 7 }]],
    [[{ id: "s-1", email: "donor@example.org" }]],
  ])(
    "a suppression read that answers %j, a row that is not an object with a text type, refuses",
    async (rows) => {
      await expect(
        consentOf({ email_suppressions: rows }, false),
      ).rejects.toThrow(/Failed to load email suppression/);
    },
  );

  it("a readable empty answer still reads as nothing found", async () => {
    await expect(
      consentOf({ donors: [], email_suppressions: [] }, true),
    ).resolves.toMatchObject({ allowed: true, suppressions: [] });
  });
});
