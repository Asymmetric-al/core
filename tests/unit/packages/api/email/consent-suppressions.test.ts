import { describe, expect, it } from "vitest";

import { evaluateEmailConsentRecord } from "../../../../../packages/api/src/email/consent";

type Suppression = {
  tenant_id?: string;
  email: string;
  suppression_type: string;
};

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";

function likeOf(pattern: string): RegExp {
  let source = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const character = pattern[i]!;
    if (character === "\\" && i + 1 < pattern.length) {
      source += pattern[(i += 1)]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    } else if (character === "%" || character === "*") {
      source += ".*";
    } else if (character === "_") {
      source += ".";
    } else {
      source += character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`, "i");
}

function suppressionsTable(rows: Suppression[], error: unknown = null) {
  const calls: unknown[][] = [];
  const client = {
    rpc: async (name: string) => ({
      data: null,
      error: { message: `unexpected ${name}` },
    }),
    from(table: string) {
      calls.push(["from", table]);
      let pattern = "";
      let tenant: unknown = null;
      let limit = Number.POSITIVE_INFINITY;
      const chain: Record<string, unknown> = {
        select: (columns: string) => {
          calls.push(["select", columns]);
          return chain;
        },
        eq: (column: string, value: unknown) => {
          calls.push(["eq", column, value]);
          if (column === "tenant_id") tenant = value;
          return chain;
        },
        ilike: (column: string, value: string) => {
          calls.push(["ilike", column, value]);
          pattern = value;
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
                        (row.tenant_id ?? TENANT) === tenant &&
                        likeOf(pattern).test(row.email),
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

const patternOf = (table: ReturnType<typeof suppressionsTable>) =>
  table.calls.find(([method]) => method === "ilike")?.[2];

describe("AL-2681 P3b-2a: the suppression read matches the address exactly, apart from case, whatever characters it holds (the auth-mail store's own read, carried over)", () => {
  it("never lets a star act as a wildcard: it asks with a one-character placeholder and keeps only the exact address", async () => {
    const lookAlike = suppressionsTable([
      { email: "axb@example.test", suppression_type: "bounce" },
    ]);
    expect(await consentOf(lookAlike, "a*b@example.test")).toMatchObject({
      allowed: true,
      suppressions: [],
    });
    expect(patternOf(lookAlike)).toBe("a_b@example.test");

    const same = suppressionsTable([
      { email: "A*B@Example.test", suppression_type: "bounce" },
    ]);
    expect(await consentOf(same, "a*b@example.test")).toMatchObject({
      allowed: false,
      reason: "suppressed",
      suppression_type: "bounce",
    });
  });

  it.each([
    ["a%b@example.test", "a\\%b@example.test"],
    ["a_b@example.test", "a\\_b@example.test"],
    ["a\\b@example.test", "a\\\\b@example.test"],
  ])(
    "escapes %s so the stored address alone matches",
    async (address, escaped) => {
      const same = suppressionsTable([
        { email: address.toUpperCase(), suppression_type: "spam" },
      ]);
      expect(await consentOf(same, ` ${address} `)).toMatchObject({
        allowed: false,
        reason: "suppressed",
      });
      expect(patternOf(same)).toBe(escaped);
      const other = suppressionsTable([
        { email: address.replace(/[%_\\]/, "x"), suppression_type: "spam" },
      ]);
      expect(await consentOf(other, address)).toMatchObject({ allowed: true });
    },
  );

  it("finds the address's hard suppression behind thirty look-alike opt-outs that share its pattern", async () => {
    const table = suppressionsTable([
      ...Array.from({ length: 30 }, (_, i) => ({
        email: `a${String.fromCharCode(97 + (i % 26))}b@example.test`,
        suppression_type: "unsubscribe",
      })),
      { email: "a*b@example.test", suppression_type: "manual" },
    ]);
    expect(await consentOf(table, "a*b@example.test")).toMatchObject({
      allowed: false,
      reason: "suppressed",
      suppression_type: "manual",
    });
  });

  it("refuses by throwing, never by missing one, when more look-alikes share the pattern than it reads", async () => {
    const table = suppressionsTable([
      ...Array.from({ length: 60 }, () => ({
        email: "axb@example.test",
        suppression_type: "unsubscribe",
      })),
      { email: "a*b@example.test", suppression_type: "bounce" },
    ]);
    await expect(consentOf(table, "a*b@example.test")).rejects.toThrow();
  });

  it("reads only this organization's suppressions, and throws when it cannot read them", async () => {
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
    ).rejects.toThrow();
  });
});

describe("AL-2681 P3b-2a fix 4: a suppression read that answers no list refuses", () => {
  const answering = (data: unknown) => ({
    rpc: async (name: string, args: Record<string, unknown>) => ({
      data: name === "normalize_email" ? String(args.raw).toLowerCase() : [],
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
