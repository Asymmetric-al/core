import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { assert, describe, expect, it } from "vitest";

import { evaluateEmailConsentRecord } from "../../../../../packages/api/src/email/consent";

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const DONOR = "2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d";
const ADDRESS = "o'brien@example.com";

type Read =
  | "normalize_email"
  | "login_ids_at_address"
  | "donors"
  | "email_suppressions";

function failingAt(failing: Read) {
  const echo = {
    message: `could not read the rows for ${ADDRESS} (filter email.ilike.${ADDRESS})`,
  };

  return createFakeSupabaseClient(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);
    const read = pathname.split("/").at(-1);

    if (read === failing) {
      return Response.json(echo, { status: 400 });
    }

    if (read === "normalize_email" || read === "mail_suppression_key") {
      const { raw } = await parsePostgrestJsonBody(
        init,
        z.object({ raw: z.string() }),
      );

      return Response.json(raw.toLowerCase());
    }

    return Response.json([]);
  });
}

describe("AL-2681 P3b-2a fix 3: a consent read that fails throws no address", () => {
  it.each([
    [
      "only hard suppressions",
      "email_suppressions",
      { hardSuppressionsOnly: true },
    ],
    [
      "every donor at the address",
      "normalize_email",
      { everyDonorAtAddress: true },
    ],
    [
      "every donor at the address",
      "login_ids_at_address",
      { everyDonorAtAddress: true },
    ],
    ["every donor at the address", "donors", { everyDonorAtAddress: true }],
    [
      "every donor at the address",
      "email_suppressions",
      { everyDonorAtAddress: true },
    ],
    ["the donor at the address", "donors", {}],
    ["the donor at the address", "email_suppressions", {}],
    ["a named donor", "donors", { donorId: DONOR }],
  ] as const)(
    "reading %s, a failed %s read whose message echoes the address throws a message with none of it",
    async (_mode, failing, options) => {
      const thrown = await evaluateEmailConsentRecord({
        supabaseAdmin: failingAt(failing),
        tenantId: TENANT,
        email: ADDRESS,
        donorId: null,
        messageType: "transactional",
        ...options,
      })
        .then(() => null)
        .catch((error: unknown) => error);

      assert.instanceOf(thrown, Error);
      expect(thrown.message).toContain("[address]");
      expect(thrown.message).not.toMatch(/@|example\.com|brien/);
    },
  );
});
