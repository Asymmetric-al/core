import { describe, expect, it, vi } from "vitest";

import { evaluateEmailConsentRecord } from "../../../../../packages/api/src/email/consent";

import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

type Suppression = {
  tenant_id?: string;
  email: string;
  suppression_type: string;
};

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";

function suppressionsTable(
  rows: Suppression[],
  options: {
    key?: string;
    readError?: { message: string };
    keyError?: { message: string };
  } = {},
) {
  const key = options.key ?? "ada@example.test";

  const store = strictTableClient(
    {
      email_suppressions: [
        ...rows.map((row, i) => ({ id: String(i), tenant_id: TENANT, ...row })),
        {
          id: "elsewhere",
          tenant_id: "another-organization",
          email: key,
          suppression_type: "manual",
        },
      ],
    },
    {
      failures: options.readError
        ? { email_suppressions: options.readError }
        : {},
    },
  );

  const rpc = vi.fn(async (name: string, _args: { raw: string }) => {
    expect(name).toBe("mail_suppression_key");

    return {
      data: options.keyError ? null : key,
      error: options.keyError ?? null,
    };
  });

  const filters: [string, unknown][][] = [];

  const client = {
    rpc,
    from(table: string) {
      const query = store.from(table);
      filters.push(vi.spyOn(query, "eq").mock.calls);

      return query;
    },
  };

  return { client, store, filters };
}

const consentOf = (
  table: ReturnType<typeof suppressionsTable>,
  email: string,
) =>
  evaluateEmailConsentRecord({
    supabaseAdmin: table.client as never,
    tenantId: TENANT,
    email,
    hardSuppressionsOnly: true,
    messageType: "transactional",
  });

const askedFor = (table: ReturnType<typeof suppressionsTable>) =>
  table.filters.flat().filter(([column]) => column === "email");

describe("AL-2681 P3b-2b fix 3: the suppression read asks for exactly the key every writer stores, the normal form of the bare address, whatever characters it holds", () => {
  it.each([
    ["a*b@example.test", "axb@example.test"],
    ["a%b@example.test", "axb@example.test"],
    ["a_b@example.test", "axb@example.test"],
  ])(
    "matches %s only by its own key and never as a pattern",
    async (address, lookAlike) => {
      const same = suppressionsTable(
        [{ email: address, suppression_type: "bounce" }],
        { key: address },
      );

      await expect(
        consentOf(same, ` ${address.toUpperCase()} `),
      ).resolves.toMatchObject({
        allowed: false,
        reason: "suppressed",
        suppression_type: "bounce",
      });
      expect(askedFor(same)).toEqual([["email", address]]);

      const other = suppressionsTable(
        [{ email: lookAlike, suppression_type: "bounce" }],
        { key: address },
      );

      await expect(consentOf(other, address)).resolves.toMatchObject({
        allowed: true,
        suppressions: [],
      });
      expect(askedFor(other)).toEqual([["email", address]]);
    },
  );

  it.each([
    ['"Name, Inc." <Ada@Example.TEST>'],
    ["Ada <ada@example.test>  "],
    ["  ADA@example.test\t"],
  ])("reads %s under the bare address's key", async (spelling) => {
    const table = suppressionsTable([
      { email: "ada@example.test", suppression_type: "spam" },
    ]);

    await expect(consentOf(table, spelling)).resolves.toMatchObject({
      allowed: false,
      suppression_type: "spam",
    });
    expect(askedFor(table)).toEqual([["email", "ada@example.test"]]);
    expect(table.client.rpc).toHaveBeenCalledWith("mail_suppression_key", {
      raw: spelling,
    });
  });

  it("refuses by throwing, never by missing one, when more rows carry the key than it reads", async () => {
    const table = suppressionsTable(
      Array.from({ length: 60 }, () => ({
        email: "ada@example.test",
        suppression_type: "unsubscribe",
      })),
    );

    await expect(consentOf(table, "ada@example.test")).rejects.toThrow(
      "Failed to load email suppression",
    );
  });

  it("reads only this organization's suppressions, and throws when it cannot read them or cannot form the key", async () => {
    const elsewhere = suppressionsTable([
      {
        tenant_id: "another-organization",
        email: "ada@example.test",
        suppression_type: "bounce",
      },
    ]);

    await expect(
      consentOf(elsewhere, "ada@example.test"),
    ).resolves.toMatchObject({
      allowed: true,
    });
    expect(elsewhere.store.calls).toEqual(["from:email_suppressions"]);
    expect(elsewhere.filters.flat()).toContainEqual(["tenant_id", TENANT]);
    await expect(
      consentOf(
        suppressionsTable([], { readError: { message: "down" } }),
        "ada@example.test",
      ),
    ).rejects.toThrow("Failed to load email suppression");
    await expect(
      consentOf(
        suppressionsTable([], { keyError: { message: "key down" } }),
        "ada@example.test",
      ),
    ).rejects.toThrow("Failed to load email suppression");
  });
});

describe("AL-2681 P3b-2a fix 4: a suppression read that answers no list refuses", () => {
  const answering = (data: unknown) => ({
    rpc: async (name: string, args: Record<string, unknown>) => ({
      data:
        name === "normalize_email" || name === "mail_suppression_key"
          ? String(args.raw).toLowerCase()
          : [],
      error: null,
    }),
    from(table: string) {
      const query = strictTableClient({
        donors: [],
        email_suppressions: [],
      }).from(table);

      if (table === "donors") {
        return Object.assign(query, { ilike: () => query });
      }

      const malformed = Promise.resolve({ data, error: null });

      return Object.assign(query, { then: malformed.then.bind(malformed) });
    },
  });

  it.each([
    ["only hard suppressions", { hardSuppressionsOnly: true }],
    ["every donor at the address", { everyDonorAtAddress: true }],
    ["the donor at the address", {}],
    ["a named donor", { donorId: "2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d" }],
  ] as const)(
    "reading %s, a suppression read answered with an object, a string, a number or nothing throws as a failed read does",
    async (_mode, options) => {
      for (const data of [{}, "rows", 1, null]) {
        await expect(
          evaluateEmailConsentRecord({
            supabaseAdmin: answering(data) as never,
            tenantId: TENANT,
            email: "giver@example.org",
            donorId: null,
            messageType: "transactional",
            ...options,
          }),
          JSON.stringify(data),
        ).rejects.toThrow("Failed to load email suppression");
      }
    },
  );
});
