import { describe, expect, it } from "vitest";

import { evaluateEmailConsentRecord } from "../../../../../packages/api/src/email/consent";

type Answers = Partial<Record<"donors" | "email_suppressions", unknown>>;

function database(answers: Answers) {
  return {
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === "normalize_email" || name === "mail_suppression_key") {
        return { data: String(args.raw).trim().toLowerCase(), error: null };
      }

      if (name === "login_ids_at_address") {
        return { data: [], error: null };
      }

      return { data: null, error: { message: `unexpected ${name}` } };
    },
    from(table: keyof Answers) {
      const answer = {
        data: table in answers ? answers[table] : [],
        error: null,
      };

      const chain: Record<string, unknown> = {};

      for (const method of ["select", "eq", "ilike", "in", "limit", "order"]) {
        chain[method] = () => chain;
      }

      chain.maybeSingle = () => Promise.resolve(answer);
      chain.then = (
        resolve: (value: unknown) => unknown,
        reject?: (reason: unknown) => unknown,
      ) => Promise.resolve(answer).then(resolve, reject);

      return chain;
    },
  };
}

const consentOf = (answers: Answers, every: boolean) =>
  evaluateEmailConsentRecord({
    supabaseAdmin: database(answers) as never,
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
