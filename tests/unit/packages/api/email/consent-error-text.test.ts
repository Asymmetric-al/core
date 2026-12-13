import { describe, expect, it } from "vitest";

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

  return {
    rpc: async (name: string, args: Record<string, unknown>) =>
      name === failing
        ? { data: null, error: echo }
        : {
            data:
              name === "normalize_email" || name === "mail_suppression_key"
                ? String(args.raw).toLowerCase()
                : [],
            error: null,
          },
    from(table: string) {
      const result =
        table === failing
          ? { data: null, error: echo }
          : { data: [], error: null };

      const chain: Record<string, unknown> = {
        then: (
          resolve: (value: unknown) => unknown,
          reject?: (reason: unknown) => unknown,
        ) => Promise.resolve(result).then(resolve, reject),
        maybeSingle: async () =>
          table === failing ? result : { data: null, error: null },
      };

      for (const method of ["select", "eq", "ilike", "in", "limit"]) {
        chain[method] = () => chain;
      }

      return chain;
    },
  };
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
        supabaseAdmin: failingAt(failing) as never,
        tenantId: TENANT,
        email: ADDRESS,
        donorId: null,
        messageType: "transactional",
        ...options,
      }).then(
        () => null,
        (error: unknown) => error,
      );

      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toContain("[address]");
      expect((thrown as Error).message).not.toMatch(/@|example\.com|brien/);
    },
  );
});
