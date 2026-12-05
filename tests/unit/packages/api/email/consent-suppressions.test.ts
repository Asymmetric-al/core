import { describe, expect, it } from "vitest";

import { evaluateEmailConsentRecord } from "../../../../../packages/api/src/email/consent";

type Suppression = {
  tenant_id?: string;
  email: string;
  suppression_type: string;
};

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";

function keyOf(raw: string): string | null {
  const key = raw.normalize("NFKC").toLowerCase().trim();
  return key === "" ? null : key;
}

function suppressionsTable(
  rows: Suppression[],
  error: unknown = null,
  keyError: unknown = null,
) {
  const calls: unknown[][] = [];
  const client = {
    rpc: async (name: string, args: { raw: string }) => {
      calls.push(["rpc", name, args.raw]);
      return name === "mail_suppression_key" && !keyError
        ? {
            data: keyOf(args.raw.match(/<([^<>]*)>\s*$/)?.[1] ?? args.raw),
            error: null,
          }
        : { data: null, error: keyError ?? { message: `unexpected ${name}` } };
    },
    from(table: string) {
      calls.push(["from", table]);
      const filters: Record<string, unknown> = {};
      let limit = Number.POSITIVE_INFINITY;
      const chain: Record<string, unknown> = {
        select: (columns: string) => {
          calls.push(["select", columns]);
          return chain;
        },
        eq: (column: string, value: unknown) => {
          calls.push(["eq", column, value]);
          filters[column] = value;
          return chain;
        },
        ilike: (column: string, value: string) => {
          calls.push(["ilike", column, value]);
          return chain;
        },
        limit: (count: number) => {
          calls.push(["limit", count]);
          limit = count;
          return chain;
        },
        then: (
          resolve: (value: unknown) => unknown,
          reject?: (reason: unknown) => unknown,
        ) =>
          Promise.resolve(
            error
              ? { data: null, error }
              : {
                  data: rows
                    .filter(
                      (row) =>
                        (row.tenant_id ?? TENANT) === filters.tenant_id &&
                        row.email === filters.email,
                    )
                    .slice(0, limit)
                    .map((row, index) => ({ id: `s-${index}`, ...row })),
                  error: null,
                },
          ).then(resolve, reject),
      };
      return chain;
    },
  };
  return { client, calls };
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
  table.calls.filter(
    ([method, column]) => method === "eq" && column === "email",
  );

describe("AL-2681 P3b-2b fix 3: the suppression read asks for exactly the key every writer stores, the normal form of the bare address, whatever characters it holds", () => {
  it.each([
    ["a*b@example.test", "axb@example.test"],
    ["a%b@example.test", "axb@example.test"],
    ["a_b@example.test", "axb@example.test"],
  ])(
    "matches %s only by its own key and never as a pattern",
    async (address, lookAlike) => {
      const same = suppressionsTable([
        { email: address, suppression_type: "bounce" },
      ]);
      expect(await consentOf(same, ` ${address.toUpperCase()} `)).toMatchObject(
        {
          allowed: false,
          reason: "suppressed",
          suppression_type: "bounce",
        },
      );
      expect(askedFor(same)).toEqual([["eq", "email", address]]);
      const other = suppressionsTable([
        { email: lookAlike, suppression_type: "bounce" },
      ]);
      expect(await consentOf(other, address)).toMatchObject({
        allowed: true,
        suppressions: [],
      });
      expect(other.calls.some(([method]) => method === "ilike")).toBe(false);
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
    expect(await consentOf(table, spelling)).toMatchObject({
      allowed: false,
      suppression_type: "spam",
    });
    expect(askedFor(table)).toEqual([["eq", "email", "ada@example.test"]]);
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
    expect(await consentOf(elsewhere, "ada@example.test")).toMatchObject({
      allowed: true,
    });
    expect(elsewhere.calls).toEqual(
      expect.arrayContaining([
        ["from", "email_suppressions"],
        ["eq", "tenant_id", TENANT],
      ]),
    );
    await expect(
      consentOf(suppressionsTable([], { message: "down" }), "ada@example.test"),
    ).rejects.toThrow("Failed to load email suppression");
    await expect(
      consentOf(
        suppressionsTable([], null, { message: "key down" }),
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
      const result =
        table === "email_suppressions"
          ? { data, error: null }
          : { data: [], error: null };
      const chain: Record<string, unknown> = {
        then: (
          resolve: (value: unknown) => unknown,
          reject?: (reason: unknown) => unknown,
        ) => Promise.resolve(result).then(resolve, reject),
        maybeSingle: async () => ({ data: null, error: null }),
      };
      for (const method of ["select", "eq", "ilike", "in", "limit"])
        chain[method] = () => chain;
      return chain;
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
